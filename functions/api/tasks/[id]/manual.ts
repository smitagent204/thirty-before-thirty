import { computeStatuses } from '../../../../shared/progress';
import { TASK_BY_ID } from '../../../../shared/tasks';
import type { PhotoMeta } from '../../../../shared/types';
import { isFingerprint } from '../../_image';
import { saveApprovedPhoto } from '../../_store';
import {
  authenticate,
  json,
  loadState,
  readJson,
  timingSafeEqual,
  type Ctx,
} from '../../_shared';

const MAX_BASE64 = 1_500_000;
const IMAGE_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/;

interface ManualBody {
  pin?: string;
  /** Кадр, который не прошёл проверку: сохраняем его в историю. */
  image?: string;
  fingerprint?: string;
  meta?: PhotoMeta;
}

/** Обычное засчитывание по коду, когда кадра нет или его не удалось сохранить. */
async function insertManualCompletion(
  env: Ctx['env'],
  telegramId: number,
  taskId: string,
  points: number,
): Promise<void> {
  await env.DB.prepare(
    `INSERT OR IGNORE INTO completions
       (telegram_id, task_id, points, manual)
     VALUES (?, ?, ?, 1)`,
  )
    .bind(telegramId, taskId, points)
    .run();
}

export const onRequestPost = async ({ request, env, params }: Ctx): Promise<Response> => {
  const auth = await authenticate(request, env);
  if (auth instanceof Response) return auth;

  if (!env.MANUAL_PIN) return json({ error: 'server_not_configured' }, 500);

  const task = TASK_BY_ID.get(params.id);
  if (!task) return json({ error: 'task_not_found' }, 404);

  const body = await readJson<ManualBody>(request);
  const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';
  if (!pin) return json({ error: 'invalid_pin' }, 400);
  if (!timingSafeEqual(pin, env.MANUAL_PIN)) {
    return json({ error: 'invalid_pin' }, 403);
  }

  try {
    const state = await loadState(env, auth.user.id);
    if (state.completed.includes(task.id)) {
      return json({ error: 'already_completed', ...state }, 409);
    }

    const statuses = computeStatuses(state.completed);
    if (statuses.get(task.id) !== 'available') {
      return json({ error: 'task_locked' }, 409);
    }

    const imageMatch = typeof body?.image === 'string' ? IMAGE_RE.exec(body.image) : null;
    const photoBase64 = imageMatch ? imageMatch[2].replace(/\s/g, '') : '';
    const photo = imageMatch && photoBase64.length <= MAX_BASE64 ? imageMatch : null;

    if (photo) {
      // Задание подтвердили кодом, но кадр проверка не приняла — всё равно
      // кладём фото в историю: в аллее и карточке должен остаться снимок.
      try {
        await saveApprovedPhoto(env, {
          telegramId: auth.user.id,
          task,
          mime: photo[1],
          base64: photoBase64,
          fingerprint: isFingerprint(body?.fingerprint)
            ? body!.fingerprint.trim().toLowerCase()
            : null,
          verdict: {
            score: 100,
            verdict: 'pass',
            reason:
              'Задание засчитано вручную по коду подтверждения — кадр сохранён в историю.',
            confidence: 1,
            deductions: [],
          },
          alreadyCompleted: false,
          manual: true,
        });
      } catch {
        // Фото не сохранилось (например, неприменённая миграция): задание
        // всё равно засчитываем обычным порядком.
        await insertManualCompletion(env, auth.user.id, task.id, task.points);
      }
    } else {
      await insertManualCompletion(env, auth.user.id, task.id, task.points);
    }

    return json({
      ...(await loadState(env, auth.user.id)),
      isOwner: auth.isOwner,
      points: task.points,
    });
  } catch {
    return json({ error: 'db_unavailable' }, 500);
  }
};
