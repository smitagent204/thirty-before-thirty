import { nextAvailableTask } from '../../../shared/progress';
import { TASKS, TASK_BY_ID } from '../../../shared/tasks';
import { evaluatePhoto, parseStoredDeductions } from '../_ai';
import {
  authenticate,
  json,
  loadState,
  readJson,
  type Ctx,
} from '../_shared';

interface ToggleBody {
  taskId?: string;
}

interface WifeTaskBody {
  taskId?: string;
}

interface DismissBody {
  taskId?: string;
  deductionId?: string;
}

interface PrizeBody {
  image?: string;
}

function getWifeId(env: Ctx['env']): number | null {
  const raw = env.USER_TELEGRAM_ID?.trim();
  const telegramId = raw ? Number(raw) : NaN;
  return raw && Number.isFinite(telegramId) && telegramId > 0 ? telegramId : null;
}

const MAX_PRIZE_BASE64 = 1_500_000;
const PRIZE_RE = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/;

async function completeAll(ctx: Ctx, telegramId: number): Promise<Response> {
  const statements = TASKS.map((task) =>
    ctx.env.DB.prepare(
      `INSERT OR IGNORE INTO completions
         (telegram_id, task_id, points, manual)
       VALUES (?, ?, ?, 0)`,
    ).bind(telegramId, task.id, task.points),
  );
  await ctx.env.DB.batch(statements);
  return json({ ...(await loadState(ctx.env, telegramId)), isOwner: true });
}

async function completeNext(ctx: Ctx, telegramId: number): Promise<Response> {
  const state = await loadState(ctx.env, telegramId);
  const next = nextAvailableTask(state.completed);
  if (!next) return json({ ...state, isOwner: true });
  await ctx.env.DB.prepare(
    `INSERT OR IGNORE INTO completions
       (telegram_id, task_id, points, manual)
     VALUES (?, ?, ?, 0)`,
  )
    .bind(telegramId, next.id, next.points)
    .run();
  return json({ ...(await loadState(ctx.env, telegramId)), isOwner: true });
}

async function toggle(ctx: Ctx, telegramId: number): Promise<Response> {
  const body = await readJson<ToggleBody>(ctx.request);
  const task = body?.taskId ? TASK_BY_ID.get(body.taskId) : undefined;
  if (!task) return json({ error: 'task_not_found' }, 404);

  const state = await loadState(ctx.env, telegramId);
  if (state.completed.includes(task.id)) {
    await ctx.env.DB.prepare(
      'DELETE FROM completions WHERE telegram_id = ? AND task_id = ?',
    )
      .bind(telegramId, task.id)
      .run();
  } else {
    await ctx.env.DB.prepare(
      `INSERT OR IGNORE INTO completions
         (telegram_id, task_id, points, manual)
       VALUES (?, ?, ?, 0)`,
    )
      .bind(telegramId, task.id, task.points)
      .run();
  }
  return json({ ...(await loadState(ctx.env, telegramId)), isOwner: true });
}

/** Прогресс второго пользователя — чтобы владелец видел его в dev-панели. */
async function wifeState(ctx: Ctx): Promise<Response> {
  const telegramId = getWifeId(ctx.env);
  if (!telegramId) {
    return json({
      completed: [],
      manualCompleted: [],
      chestOpened: false,
      configured: false,
      photos: [],
    });
  }

  const state = await loadState(ctx.env, telegramId);

  // Оценки фото — вспомогательные данные для списка переоценки. Если этот
  // запрос не пройдёт, прогресс жены всё равно должен отдаваться.
  let photos: Array<{
    taskId: string;
    score: number;
    verdict: string;
    appealedAt: string | null;
    createdAt: string;
  }> = [];
  let photosError: string | null = null;

  try {
    const rows = await ctx.env.DB.prepare(
      `SELECT p.task_id, p.score, p.verdict, p.appealed_at, p.created_at
       FROM photos AS p
       WHERE p.telegram_id = ?
         AND p.rowid = (
           SELECT q.rowid FROM photos AS q
           WHERE q.telegram_id = p.telegram_id AND q.task_id = p.task_id
           ORDER BY q.created_at DESC, q.rowid DESC
           LIMIT 1
         )`,
    )
      .bind(telegramId)
      .all<{
        task_id: string;
        score: number;
        verdict: string;
        appealed_at: string | null;
        created_at: string;
      }>();

    photos = (rows.results ?? []).map((row) => ({
      taskId: row.task_id,
      score: row.score,
      verdict: row.verdict,
      appealedAt: row.appealed_at,
      createdAt: row.created_at,
    }));
  } catch {
    photosError = 'photos_unavailable';
  }

  return json({ ...state, configured: true, photos, photosError });
}

/** Детали задания жены: дата выполнения, фото и комментарий ИИ. */
async function wifeTask(ctx: Ctx): Promise<Response> {
  const body = await readJson<WifeTaskBody>(ctx.request);
  const task = body?.taskId ? TASK_BY_ID.get(body.taskId) : undefined;
  if (!task) return json({ error: 'task_not_found' }, 404);

  const telegramId = getWifeId(ctx.env);
  if (!telegramId) return json({ error: 'wife_not_configured' }, 400);

  const completion = await ctx.env.DB.prepare(
    `SELECT manual, created_at
     FROM completions
     WHERE telegram_id = ? AND task_id = ?`,
  )
    .bind(telegramId, task.id)
    .first<{ manual: number; created_at: string }>();

  if (!completion) {
    return json({ completed: false, manual: false, createdAt: null, photo: null });
  }

  const photo = await ctx.env.DB.prepare(
    `SELECT mime, image, score, verdict, reason, confidence, deductions,
            appealed_at, appeal_prev_score, appeal_text,
            appeal_prev_deductions, appeal_reason, created_at
     FROM photos
     WHERE telegram_id = ? AND task_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  )
    .bind(telegramId, task.id)
    .first<{
      mime: string;
      image: string;
      score: number;
      verdict: string;
      reason: string;
      confidence: number;
      deductions: string;
      appealed_at: string | null;
      appeal_prev_score: number | null;
      appeal_text: string | null;
      appeal_prev_deductions: string | null;
      appeal_reason: string | null;
      created_at: string;
    }>();

  return json({
    completed: true,
    manual: completion.manual === 1,
    createdAt: completion.created_at,
    photo: photo
      ? {
          image: `data:${photo.mime};base64,${photo.image}`,
          score: photo.score,
          verdict: photo.verdict,
          reason: photo.reason,
          deductions: parseStoredDeductions(photo.deductions),
          confidence: photo.confidence,
          appealedAt: photo.appealed_at,
          appealScoreBefore: photo.appeal_prev_score,
          appealText: photo.appeal_text,
          appealDeductions: parseStoredDeductions(photo.appeal_prev_deductions),
          appealReason: photo.appeal_reason,
          createdAt: photo.created_at,
        }
      : null,
  });
}

/** Один раз пересчитывает оценку сохранённого фото жены по актуальным правилам. */
async function recheckWifeTask(ctx: Ctx): Promise<Response> {
  const body = await readJson<WifeTaskBody>(ctx.request);
  const task = body?.taskId ? TASK_BY_ID.get(body.taskId) : undefined;
  if (!task) return json({ error: 'task_not_found' }, 404);

  const telegramId = getWifeId(ctx.env);
  if (!telegramId) return json({ error: 'wife_not_configured' }, 400);

  const completion = await ctx.env.DB.prepare(
    'SELECT 1 AS done FROM completions WHERE telegram_id = ? AND task_id = ?',
  )
    .bind(telegramId, task.id)
    .first<{ done: number }>();
  if (!completion) return json({ error: 'task_not_completed' }, 404);

  const photo = await ctx.env.DB.prepare(
    `SELECT id, mime, image, score, verdict, reason, deductions, appealed_at, proof_at
     FROM photos
     WHERE telegram_id = ? AND task_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  )
    .bind(telegramId, task.id)
    .first<{
      id: string;
      mime: string;
      image: string;
      score: number;
      verdict: string;
      reason: string;
      deductions: string;
      appealed_at: string | null;
      proof_at: string | null;
    }>();
  if (!photo) return json({ error: 'photo_not_found' }, 404);

  try {
    // Переоценка — это свежий взгляд по новым правилам, без привязки к старому
    // баллу: иначе модель просто повторяет прежнюю оценку.
    const verdict = await evaluatePhoto(ctx.env, task, `data:${photo.mime};base64,${photo.image}`);

    // Ранее принятое фото не проваливаем задним числом: если новая проверка
    // ниже порога, оставляем прежнюю оценку и показываем кандидата в отчёте.
    if (photo.verdict === 'pass' && verdict.verdict === 'fail') {
      return json({
        taskId: task.id,
        title: task.title,
        oldScore: photo.score,
        newScore: verdict.score,
        oldVerdict: photo.verdict,
        verdict: photo.verdict,
        reason: photo.reason,
        deductions: parseStoredDeductions(photo.deductions),
        improved: false,
        kept: true,
        candidateReason: verdict.reason,
        candidateDeductions: verdict.deductions ?? [],
      });
    }

    // Если фото уже оспаривалось, а переоценка сделала его хуже, старый
    // пересмотр больше не актуален: снимаем отметку — апелляцию можно подать заново.
    const appealReset = Boolean(photo.appealed_at) && verdict.score < photo.score;
    // Свежая переоценка — новая ситуация: если сомнение в оригинальности
    // появилось снова, второй ракурс можно доказать заново.
    const proofReset = Boolean(photo.proof_at);

    await ctx.env.DB.prepare(
      `UPDATE photos
       SET score = ?, verdict = ?, reason = ?, confidence = ?, deductions = ?
       ${appealReset
         ? `, appealed_at = NULL, appeal_text = NULL, appeal_prev_score = NULL,
              appeal_prev_deductions = NULL, appeal_reason = NULL`
         : ''}
       ${proofReset ? `, proof_at = NULL, proof_reason = NULL, proof_prev_score = NULL` : ''}
       WHERE id = ?`,
    )
      .bind(
        verdict.score,
        verdict.verdict,
        verdict.reason,
        verdict.confidence,
        JSON.stringify(verdict.deductions ?? []),
        photo.id,
      )
      .run();

    return json({
      taskId: task.id,
      title: task.title,
      oldScore: photo.score,
      newScore: verdict.score,
      oldVerdict: photo.verdict,
      verdict: verdict.verdict,
      reason: verdict.reason,
      deductions: verdict.deductions ?? [],
      improved: verdict.score > photo.score,
      appealReset,
    });
  } catch {
    return json({ error: 'ai_unavailable' }, 502);
  }
}

/** Владелец может убрать конкретный минус, если ИИ ошибся. */
async function dismissWifeDeduction(ctx: Ctx): Promise<Response> {
  const body = await readJson<DismissBody>(ctx.request);
  const task = body?.taskId ? TASK_BY_ID.get(body.taskId) : undefined;
  const deductionId = body?.deductionId?.trim();
  if (!task || !deductionId) return json({ error: 'invalid_request' }, 400);

  const telegramId = getWifeId(ctx.env);
  if (!telegramId) return json({ error: 'wife_not_configured' }, 400);

  const photo = await ctx.env.DB.prepare(
    `SELECT id, score, verdict, reason, deductions
     FROM photos
     WHERE telegram_id = ? AND task_id = ?
     ORDER BY created_at DESC, rowid DESC
     LIMIT 1`,
  )
    .bind(telegramId, task.id)
    .first<{
      id: string;
      score: number;
      verdict: string;
      reason: string;
      deductions: string;
    }>();
  if (!photo) return json({ error: 'photo_not_found' }, 404);

  const list = parseStoredDeductions(photo.deductions);
  const next = list.filter((item) => (item.id ?? item.label) !== deductionId);
  if (next.length === list.length) return json({ error: 'deduction_not_found' }, 404);

  const total = next.reduce((sum, item) => sum + item.percent, 0);
  const score = Math.max(0, 100 - total);
  const verdict = score >= 70 ? 'pass' : 'fail';

  await ctx.env.DB.prepare(
    'UPDATE photos SET score = ?, verdict = ?, deductions = ? WHERE id = ?',
  )
    .bind(score, verdict, JSON.stringify(next), photo.id)
    .run();

  return json({
    taskId: task.id,
    title: task.title,
    score,
    verdict,
    reason: photo.reason,
    deductions: next,
  });
}

/**
 * Полный сброс одного задания жены: выполнение и все фото по нему, чтобы
 * задание можно было пройти заново. Действует только владелец.
 */
async function resetWifeTask(ctx: Ctx): Promise<Response> {
  const body = await readJson<WifeTaskBody>(ctx.request);
  const task = body?.taskId ? TASK_BY_ID.get(body.taskId) : undefined;
  if (!task) return json({ error: 'task_not_found' }, 404);

  const telegramId = getWifeId(ctx.env);
  if (!telegramId) return json({ error: 'wife_not_configured' }, 400);

  const photos = await ctx.env.DB.prepare(
    'SELECT COUNT(*) AS total FROM photos WHERE telegram_id = ? AND task_id = ?',
  )
    .bind(telegramId, task.id)
    .first<{ total: number }>();

  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM photos WHERE telegram_id = ? AND task_id = ?')
      .bind(telegramId, task.id),
    ctx.env.DB.prepare('DELETE FROM completions WHERE telegram_id = ? AND task_id = ?')
      .bind(telegramId, task.id),
  ]);

  return json({
    taskId: task.id,
    title: task.title,
    deletedPhotos: photos?.total ?? 0,
  });
}

async function reset(ctx: Ctx, telegramId: number): Promise<Response> {
  await ctx.env.DB.batch([
    ctx.env.DB.prepare('DELETE FROM completions WHERE telegram_id = ?').bind(telegramId),
    ctx.env.DB.prepare('DELETE FROM photos WHERE telegram_id = ?').bind(telegramId),
    ctx.env.DB.prepare('DELETE FROM app_state WHERE telegram_id = ?').bind(telegramId),
  ]);
  return json({ completed: [], manualCompleted: [], chestOpened: false, isOwner: true });
}

/** Загрузка чувствительного QR-приза. Доступна только владельцу. */
async function savePrize(ctx: Ctx): Promise<Response> {
  const body = await readJson<PrizeBody>(ctx.request);
  const match = typeof body?.image === 'string' ? PRIZE_RE.exec(body.image) : null;
  if (!match) return json({ error: 'invalid_image' }, 400);

  const base64 = match[2].replace(/\s/g, '');
  if (base64.length > MAX_PRIZE_BASE64) return json({ error: 'image_too_large' }, 413);

  await ctx.env.DB.prepare(
    `INSERT INTO prizes (id, mime, image, updated_at)
     VALUES ('main', ?, ?, datetime('now'))
     ON CONFLICT(id) DO UPDATE SET
       mime = excluded.mime,
       image = excluded.image,
       updated_at = datetime('now')`,
  )
    .bind(match[1], base64)
    .run();

  return json({ ok: true });
}

export const onRequestPost = async (ctx: Ctx): Promise<Response> => {
  const auth = await authenticate(ctx.request, ctx.env);
  if (auth instanceof Response) return auth;
  if (!auth.isOwner) return json({ error: 'forbidden' }, 403);

  try {
    switch (ctx.params.action) {
      case 'complete-all':
        return await completeAll(ctx, auth.user.id);
      case 'complete-next':
        return await completeNext(ctx, auth.user.id);
      case 'toggle':
        return await toggle(ctx, auth.user.id);
      case 'reset':
        return await reset(ctx, auth.user.id);
      case 'wife':
        return await wifeState(ctx);
      case 'wife-task':
        return await wifeTask(ctx);
      case 'recheck-wife-task':
        return await recheckWifeTask(ctx);
      case 'dismiss-wife-deduction':
        return await dismissWifeDeduction(ctx);
      case 'reset-wife-task':
        return await resetWifeTask(ctx);
      case 'prize':
        return await savePrize(ctx);
      default:
        return json({ error: 'unknown_action' }, 404);
    }
  } catch {
    return json({ error: 'db_unavailable' }, 500);
  }
};
