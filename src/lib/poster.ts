import type { Task } from '@shared/types';

/**
 * Постер «30 до 30»: все карточки аллеи на одном листе A4 (300 dpi).
 * Рисуем вручную на canvas, а не скриншотим DOM: так текст остаётся резким,
 * а размер файла предсказуемым.
 */

export interface PosterCard {
  task: Task;
  image: string | null;
  praise: string | null;
  score: number | null;
  completed: boolean;
  manual: boolean;
  /** Уже отформатированная дата выполнения. */
  date: string;
}

export interface PosterMeta {
  points: number;
  totalPoints: number;
  completedCount: number;
  totalTasks: number;
  wifeMode: boolean;
}

/** A4 при 300 dpi: печать без потери резкости. */
const SHEET_W = 2480;
const SHEET_H = 3508;

const SERIF = 'Georgia, "Times New Roman", serif';
const SANS = '-apple-system, BlinkMacSystemFont, "Segoe UI", Helvetica, Arial, sans-serif';

const GOLD = '#ffd75e';
const GOLD_SOFT = '#d9c39a';
const MUTED = '#9c8a6e';
const TEXT = '#f3e7cf';

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
): void {
  const r = Math.min(radius, width / 2, height / 2);
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + width, y, x + width, y + height, r);
  ctx.arcTo(x + width, y + height, x, y + height, r);
  ctx.arcTo(x, y + height, x, y, r);
  ctx.arcTo(x, y, x + width, y, r);
  ctx.closePath();
}

/** Разбивает текст по ширине, обрезая по числу строк с многоточием. */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  let index = 0;

  for (; index < words.length; index += 1) {
    const word = words[index];
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !current) {
      current = candidate;
      continue;
    }
    lines.push(current);
    current = word;
    if (lines.length === maxLines) break;
  }

  if (current && lines.length < maxLines) lines.push(current);
  const truncated = index < words.length - 1 || (index < words.length && lines.length === maxLines);
  if (truncated && lines.length > 0) {
    let last = lines[lines.length - 1];
    while (last.length > 0 && ctx.measureText(`${last}…`).width > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    lines[lines.length - 1] = `${last}…`;
  }
  return lines;
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/** Фото вписывается в область как object-fit: cover. */
function drawCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / image.naturalWidth, height / image.naturalHeight);
  const sourceW = width / scale;
  const sourceH = height / scale;
  const sourceX = (image.naturalWidth - sourceW) / 2;
  const sourceY = (image.naturalHeight - sourceH) / 2;
  ctx.drawImage(image, sourceX, sourceY, sourceW, sourceH, x, y, width, height);
}

function drawBackground(ctx: CanvasRenderingContext2D): void {
  const background = ctx.createLinearGradient(0, 0, SHEET_W, SHEET_H);
  background.addColorStop(0, '#1c1208');
  background.addColorStop(0.5, '#241708');
  background.addColorStop(1, '#150d06');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, SHEET_W, SHEET_H);

  const glow = ctx.createRadialGradient(
    SHEET_W / 2,
    SHEET_H * 0.28,
    120,
    SHEET_W / 2,
    SHEET_H * 0.28,
    SHEET_W * 0.9,
  );
  glow.addColorStop(0, 'rgba(255, 190, 70, 0.14)');
  glow.addColorStop(1, 'rgba(255, 190, 70, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, SHEET_W, SHEET_H);

  // Тонкая золотая рамка по краю листа.
  ctx.strokeStyle = 'rgba(255, 215, 94, 0.32)';
  ctx.lineWidth = 6;
  roundRect(ctx, 40, 40, SHEET_W - 80, SHEET_H - 80, 28);
  ctx.stroke();
}

function drawHeader(
  ctx: CanvasRenderingContext2D,
  meta: PosterMeta,
  stamp: string,
): void {
  const crestX = 200;
  const crestY = 210;
  const crestR = 82;

  const crest = ctx.createLinearGradient(crestX - crestR, crestY - crestR, crestX + crestR, crestY + crestR);
  crest.addColorStop(0, '#ffe9a8');
  crest.addColorStop(1, '#c9922c');
  ctx.fillStyle = crest;
  ctx.beginPath();
  ctx.arc(crestX, crestY, crestR, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = 'rgba(80, 45, 10, 0.7)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.arc(crestX, crestY, crestR - 8, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#2a1a0e';
  ctx.font = `700 58px ${SERIF}`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('30', crestX, crestY + 3);

  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = GOLD;
  ctx.font = `700 92px ${SERIF}`;
  ctx.fillText('30 ДО 30', 330, 205);

  ctx.fillStyle = GOLD_SOFT;
  ctx.font = `italic 44px ${SERIF}`;
  ctx.fillText('путь к тридцати', 334, 268);

  ctx.textAlign = 'right';
  ctx.fillStyle = TEXT;
  ctx.font = `600 38px ${SANS}`;
  ctx.fillText(`${meta.completedCount} из ${meta.totalTasks} заданий`, SHEET_W - 170, 186);

  ctx.fillStyle = GOLD_SOFT;
  ctx.font = `34px ${SANS}`;
  ctx.fillText(`${meta.points} / ${meta.totalPoints} баллов`, SHEET_W - 170, 238);

  if (meta.wifeMode) {
    ctx.fillStyle = MUTED;
    ctx.font = `28px ${SANS}`;
    ctx.fillText('прогресс жены', SHEET_W - 170, 288);
  }

  ctx.textAlign = 'left';
  ctx.strokeStyle = 'rgba(255, 215, 94, 0.28)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(170, 330);
  ctx.lineTo(SHEET_W - 170, 330);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(255, 215, 94, 0.55)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(SHEET_W / 2 - 120, 330);
  ctx.lineTo(SHEET_W / 2 + 120, 330);
  ctx.stroke();

  ctx.fillStyle = MUTED;
  ctx.font = `26px ${SANS}`;
  ctx.textAlign = 'right';
  ctx.fillText(stamp, SHEET_W - 170, 318);
  ctx.textAlign = 'left';
}

function drawCard(
  ctx: CanvasRenderingContext2D,
  card: PosterCard,
  image: HTMLImageElement | null,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const pad = 12;
  // Чуть меньше фото в пользу текста: названия должны читаться и на A5.
  const photoH = Math.round(height * 0.48);

  ctx.save();
  roundRect(ctx, x, y, width, height, 18);
  ctx.fillStyle = card.completed ? 'rgba(44, 27, 10, 0.92)' : 'rgba(255, 255, 255, 0.035)';
  ctx.fill();
  ctx.strokeStyle = card.completed ? 'rgba(255, 215, 94, 0.28)' : 'rgba(255, 255, 255, 0.09)';
  ctx.lineWidth = 3;
  ctx.stroke();

  // Фото.
  const photoW = width - pad * 2;
  ctx.save();
  roundRect(ctx, x + pad, y + pad, photoW, photoH, 12);
  ctx.clip();

  if (card.completed && image) {
    drawCover(ctx, image, x + pad, y + pad, photoW, photoH);
  } else if (card.completed) {
    const fallback = ctx.createLinearGradient(x, y, x + width, y + height);
    fallback.addColorStop(0, '#3a2710');
    fallback.addColorStop(1, '#241708');
    ctx.fillStyle = fallback;
    ctx.fillRect(x + pad, y + pad, photoW, photoH);
    // Засчитано без фото — та же медаль, что и в аллее.
    ctx.font = `64px ${SANS}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('🏅', x + width / 2, y + pad + photoH / 2);
  } else {
    // Задание ещё впереди — только знак вопроса, как в аллее.
    ctx.fillStyle = 'rgba(0, 0, 0, 0.28)';
    ctx.fillRect(x + pad, y + pad, photoW, photoH);
    ctx.fillStyle = 'rgba(217, 195, 154, 0.32)';
    ctx.font = `700 104px ${SERIF}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', x + width / 2, y + pad + photoH / 2);
  }

  // Баллы поверх фото.
  if (card.completed && card.score !== null) {
    const chip = `${card.score}%`;
    ctx.font = `700 24px ${SANS}`;
    const chipW = ctx.measureText(chip).width + 26;
    roundRect(ctx, x + width - pad - chipW - 6, y + pad + 8, chipW, 38, 19);
    ctx.fillStyle = 'rgba(20, 12, 5, 0.78)';
    ctx.fill();
    ctx.fillStyle = GOLD;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(chip, x + width - pad - chipW / 2 - 6, y + pad + 27);
  }
  ctx.restore();

  // Тексты.
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  let cursorY = y + pad + photoH + 40;

  ctx.fillStyle = card.completed ? TEXT : 'rgba(243, 231, 207, 0.55)';
  ctx.font = `600 32px ${SANS}`;
  const titleLines = wrapText(ctx, card.task.title, width - pad * 2, 2);
  titleLines.forEach((line) => {
    ctx.fillText(line, x + pad, cursorY);
    cursorY += 38;
  });

  cursorY += 4;
  ctx.font = `23px ${SANS}`;
  const praise =
    card.completed && card.praise
      ? card.praise
      : card.completed
        ? card.manual
          ? 'Засчитано вручную — по коду подтверждения.'
          : 'Фото и комментарий пока недоступны.'
        : 'Задание ещё впереди.';
  ctx.fillStyle = card.completed ? GOLD_SOFT : MUTED;
  const praiseLines = wrapText(ctx, praise, width - pad * 2, 2);
  praiseLines.forEach((line) => {
    ctx.fillText(line, x + pad, cursorY);
    cursorY += 28;
  });

  const footer = card.completed
    ? card.date || (card.manual ? 'вручную' : '')
    : 'ещё не выполнено';
  if (footer) {
    ctx.fillStyle = MUTED;
    ctx.font = `20px ${SANS}`;
    ctx.fillText(footer, x + pad, y + height - pad - 6);
  }

  ctx.restore();
}

/** Рисует постер и отдаёт JPEG: резко, но без десятков мегабайт PNG. */
export async function renderPoster(
  cards: PosterCard[],
  meta: PosterMeta,
): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = SHEET_W;
  canvas.height = SHEET_H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('canvas_unavailable');

  const images = new Map<string, HTMLImageElement | null>();
  await Promise.all(
    cards
      .filter((card) => card.image)
      .map(async (card) => {
        if (!card.image || images.has(card.task.id)) return;
        images.set(card.task.id, await loadImage(card.image));
      }),
  );

  drawBackground(ctx);

  const stamp = new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(new Date());
  drawHeader(ctx, meta, stamp);

  const columns = 5;
  const rows = 6;
  const marginX = 150;
  const gridTop = 386;
  const gridBottom = SHEET_H - 200;
  const gapX = 26;
  const gapY = 24;
  const cardW = (SHEET_W - marginX * 2 - gapX * (columns - 1)) / columns;
  const cardH = (gridBottom - gridTop - gapY * (rows - 1)) / rows;

  cards.forEach((card, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    drawCard(
      ctx,
      card,
      images.get(card.task.id) ?? null,
      marginX + column * (cardW + gapX),
      gridTop + row * (cardH + gapY),
      cardW,
      cardH,
    );
  });

  // Дату уже показывает шапка — в подвале только подпись.
  ctx.fillStyle = MUTED;
  ctx.font = `26px ${SANS}`;
  ctx.textAlign = 'center';
  ctx.fillText('Личный квест «30 до 30»', SHEET_W / 2, SHEET_H - 120);
  ctx.textAlign = 'left';

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob);
        else reject(new Error('poster_failed'));
      },
      'image/jpeg',
      0.94,
    );
  });
}

/** Скачивание файла через ссылку — работает и в Telegram WebView. */
export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 5000);
}

type ShareNavigator = Navigator & {
  canShare?: (data?: { files?: File[] }) => boolean;
  share?: (data: { files?: File[] }) => Promise<void>;
};

function getShareNavigator(): ShareNavigator {
  return navigator as ShareNavigator;
}

/**
 * «Поделиться»: отдаём файлом, а не картинкой — так Telegram и другие
 * мессенджеры не пережимают постер и надписи остаются читаемыми.
 * Без title: иначе мессенджер прикрепляет текст подписью к фото.
 */
export async function shareBlob(blob: Blob, filename: string): Promise<boolean> {
  const nav = getShareNavigator();
  if (!nav.share) return false;

  // Сначала пробуем документ (без пережима), потом — обычную картинку.
  const variants = [
    new File([blob], filename, { type: 'application/octet-stream' }),
    new File([blob], filename, { type: blob.type || 'image/jpeg' }),
  ];
  for (let index = 0; index < variants.length; index += 1) {
    const file = variants[index];
    if (nav.canShare && !nav.canShare({ files: [file] })) continue;
    try {
      await nav.share({ files: [file] });
      return true;
    } catch (error) {
      // Закрытие шторки — не повод подменять файл; иначе пробуем картинку.
      const aborted = (error as { name?: string })?.name === 'AbortError';
      if (aborted || index === variants.length - 1) throw error;
    }
  }
  return false;
}

/**
 * Сохранение на iPhone: «скачать» через <a download> там открывает картинку
 * на весь экран. Вместо этого отдаём JPEG в системную шторку — в ней есть
 * пункт «Сохранить изображение», и постер попадает в «Фото».
 */
export async function saveToGallery(blob: Blob, filename: string): Promise<boolean> {
  const nav = getShareNavigator();
  if (!nav.share) return false;
  const file = new File([blob], filename, { type: blob.type || 'image/jpeg' });
  if (nav.canShare && !nav.canShare({ files: [file] })) return false;
  await nav.share({ files: [file] });
  return true;
}

/** На iOS и iPadOS скачивание ссылкой не работает — нужна системная шторка. */
export function needsShareToSave(): boolean {
  const nav = navigator as ShareNavigator & { maxTouchPoints?: number };
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.userAgent.includes('Mac') && (nav.maxTouchPoints ?? 0) > 1)
  );
}
