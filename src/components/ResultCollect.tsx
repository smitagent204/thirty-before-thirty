import { useEffect, useMemo, useRef, useState, type SyntheticEvent } from 'react';
import type { PosterCard } from '../lib/poster';

interface ResultCollectProps {
  cards: PosterCard[];
  /** Где карточка сейчас на экране: оттуда она и полетит. */
  sources: Array<DOMRect | null>;
  /** Размер карточки аллеи в пикселях: полёт масштабирует её целиком. */
  natural: { width: number; height: number };
  /**
   * Раскладка листа: placement[ячейка] = индекс карточки. Тот же порядок,
   * что получит постер, — иначе фото не совпадёт с полётом.
   */
  placement: number[];
  /** Момент вспышки — в этот день строится постер. */
  onFlash: () => void;
  /** Карточки полетели обратно: можно показывать результат, не дожидаясь. */
  onBack: () => void;
  /** Карточки вернулись на места, слой можно убирать. */
  onFinish: () => void;
  /** Шторка уже перекрыла фон своим затемнением — гасим затемнение слоя. */
  dimmed?: boolean;
}

const COLUMNS = 5;
const ROWS = 6;
/** Пропорции листа A4: сетка выглядит как будущий постер. */
const SHEET_RATIO = 0.707;

/** Тайминг: сборка → пауза со вспышкой → разлёт. */
const GATHER_MS = 1150;
/** Пауза с готовой доской после вспышки: короткая — шторка уже ждёт. */
const HOLD_MS = 900;
const BACK_MS = 900;
const BACK_SPREAD_MS = 430;

/** Карточки, которые сейчас перед глазами, уходят первыми и без задержки. */
const VISIBLE_SPREAD_MS = 120;
/** Остальные подтягиваются с краёв экрана вразнобой. */
const HIDDEN_SPREAD_MS = 800;
const HIDDEN_DELAY_MS = 110;

const GATHER_END = GATHER_MS + HIDDEN_DELAY_MS + HIDDEN_SPREAD_MS;
const FLASH_AT = GATHER_END + 40;
const BACK_AT = GATHER_END + HOLD_MS;
const FINISH_AT = BACK_AT + BACK_MS + BACK_SPREAD_MS + 280;

/** Цвет пути по уровню задания: 1 — золото, 2 — зелень, 3 — холодный синий, 4 — фиолет. */
const LEVEL_COLORS: Record<number, string> = {
  1: '#ffd75e',
  2: '#7fe08a',
  3: '#8fb6ff',
  4: '#d9a3ff',
};

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Карточка в полёте: позиция левого верхнего угла и общий масштаб. */
interface Spot {
  left: number;
  top: number;
  scale: number;
}

interface Flight {
  card: PosterCard;
  from: Spot;
  to: Spot;
  delayGather: number;
  delayBack: number;
  color: string;
}

/** Куда полетит каждая карточка: сетка по центру экрана в пропорциях A4. */
function buildCells(count: number): Box[] {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const height = Math.min(vh * 0.74, (vw * 0.84) / SHEET_RATIO);
  const width = height * SHEET_RATIO;
  const left = (vw - width) / 2;
  const top = (vh - height) / 2;
  const pad = width * 0.035;
  const gap = width * 0.014;
  const cellW = (width - pad * 2 - gap * (COLUMNS - 1)) / COLUMNS;
  const cellH = (height - pad * 2 - gap * (ROWS - 1)) / ROWS;

  return Array.from({ length: count }, (_, index) => ({
    left: left + pad + (index % COLUMNS) * (cellW + gap),
    top: top + pad + Math.floor(index / COLUMNS) * (cellH + gap),
    width: cellW,
    height: cellH,
  }));
}

function visibleAt(source: DOMRect | null): boolean {
  if (!source) return false;
  const vw = window.innerWidth;
  return source.left + source.width > 40 && source.left < vw - 40 && source.width > 40;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

const easeInOutCubic = (value: number): number =>
  value < 0.5 ? 4 * value ** 3 : 1 - (-2 * value + 2) ** 3 / 2;

const lerp = (from: number, to: number, progress: number): number =>
  from + (to - from) * progress;

const clamp01 = (value: number): number => Math.max(0, Math.min(1, value));

/**
 * «Сборка результата»: карточки слетаются с карусели в сетку A4, замирают,
 * вспышка как у фотоаппарата — и разлетаются обратно.
 *
 * В полёте карточки — те же самые карточки аллеи (общие классы), только
 * уменьшенные transform: scale. Поэтому в момент старта подмена незаметна.
 * Движение считаем в requestAnimationFrame — нужны частицы в каждой точке пути.
 */
export function ResultCollect({
  cards,
  sources,
  natural,
  placement,
  onFlash,
  onBack,
  onFinish,
  dimmed = false,
}: ResultCollectProps) {
  const [flash, setFlash] = useState(false);
  const sparkLayerRef = useRef<HTMLDivElement | null>(null);
  const cardEls = useRef<Array<HTMLDivElement | null>>([]);

  // Колбэки держим в ref: родитель перерисовывается, когда постер готов,
  // и новая ссылка на функцию перезапускала бы эффект — анимация зацикливалась.
  const flashCb = useRef(onFlash);
  flashCb.current = onFlash;
  const backCb = useRef(onBack);
  backCb.current = onBack;
  const finishCb = useRef(onFinish);
  finishCb.current = onFinish;

  const reduced = useMemo(
    () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    [],
  );

  const flights = useMemo<Flight[]>(() => {
    // Ячейки уже перемешаны заранее — в том же порядке будет нарисован постер.
    const cells = buildCells(cards.length);
    const cellOf = new Array<number>(cards.length);
    placement.forEach((cardIndex, cellIndex) => {
      cellOf[cardIndex] = cellIndex;
    });
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const edgeScale = 0.78;
    const edgeWidth = natural.width * edgeScale;

    const fit = (cell: Box): Spot => {
      const scale = Math.min(cell.width / natural.width, cell.height / natural.height);
      return {
        left: cell.left + (cell.width - natural.width * scale) / 2,
        top: cell.top + (cell.height - natural.height * scale) / 2,
        scale,
      };
    };

    // Карточка, которая сейчас в центре экрана: от неё отсчитываем, кто из
    // скрытых подлетает слева, а кто справа (по кругу, а не по чётности).
    const count = cards.length;
    let centerIndex = 0;
    let centerDistance = Number.POSITIVE_INFINITY;
    cards.forEach((_, index) => {
      const source = sources[index] ?? null;
      if (!visibleAt(source) || !source) return;
      const distance = Math.abs(source.left + source.width / 2 - vw / 2);
      if (distance < centerDistance) {
        centerDistance = distance;
        centerIndex = index;
      }
    });

    return cards.map((card, index) => {
      const source = sources[index] ?? null;
      const visible = visibleAt(source);
      const circular = ((index - centerIndex + count * 1.5) % count) - count / 2;
      const fromLeft = circular < 0;
      const from: Spot =
        visible && source
          ? {
              left: source.left,
              top: source.top,
              scale: clamp(source.width / natural.width, 0.3, 1.35),
            }
          : {
              // Стартуем полностью за краем экрана: на телефоне карточка
              // иначе торчит из-за борта и выдает «заготовку» до старта.
              left: fromLeft ? -edgeWidth - 32 : vw + 32,
              top: vh * 0.16 + Math.random() * vh * 0.42,
              scale: edgeScale,
            };

      return {
        card,
        from,
        to: fit(cells[cellOf[index] ?? index]),
        // Три карточки перед глазами уходят первыми, остальные — следом.
        delayGather: visible
          ? Math.random() * VISIBLE_SPREAD_MS
          : HIDDEN_DELAY_MS + Math.random() * HIDDEN_SPREAD_MS,
        delayBack: Math.random() * BACK_SPREAD_MS,
        color: LEVEL_COLORS[card.task.level] ?? LEVEL_COLORS[1],
      };
    });
  }, [cards, natural, sources, placement]);

  useEffect(() => {
    if (reduced) {
      flashCb.current();
      backCb.current();
      const timer = window.setTimeout(() => finishCb.current(), 620);
      return () => window.clearTimeout(timer);
    }

    const startedAt = performance.now();
    const lastSpark = flights.map(() => 0);
    let frame = 0;

    const spawnSpark = (x: number, y: number, color: string) => {
      const layer = sparkLayerRef.current;
      if (!layer) return;
      const dot = document.createElement('span');
      const size = 3 + Math.random() * 4;
      dot.className = 'collect-spark';
      dot.style.left = `${x}px`;
      dot.style.top = `${y}px`;
      dot.style.width = `${size}px`;
      dot.style.height = `${size}px`;
      dot.style.background = color;
      dot.style.boxShadow = `0 0 8px ${color}`;
      layer.appendChild(dot);
      window.setTimeout(() => dot.remove(), 620);
    };

    const tick = (now: number) => {
      const elapsed = now - startedAt;
      const isBack = elapsed >= BACK_AT;

      flights.forEach((flight, index) => {
        const node = cardEls.current[index];
        if (!node) return;

        const delay = isBack ? flight.delayBack : flight.delayGather;
        const progress = clamp01(
          (elapsed - (isBack ? BACK_AT : 0) - delay) / (isBack ? BACK_MS : GATHER_MS),
        );
        const eased = easeInOutCubic(progress);
        const from = isBack ? flight.to : flight.from;
        const to = isBack ? flight.from : flight.to;

        const left = lerp(from.left, to.left, eased);
        const top = lerp(from.top, to.top, eased);
        const scale = lerp(from.scale, to.scale, eased);

        node.style.left = `${left}px`;
        node.style.top = `${top}px`;
        node.style.transform = `scale(${scale})`;
        node.style.setProperty('--glow', flight.color);

        if (!isBack && progress > 0.02 && progress < 0.96 && elapsed - lastSpark[index] > 58) {
          lastSpark[index] = elapsed;
          const width = natural.width * scale;
          const height = natural.height * scale;
          spawnSpark(
            left + width / 2 + (Math.random() - 0.5) * width * 0.5,
            top + height / 2 + (Math.random() - 0.5) * height * 0.5,
            flight.color,
          );
        }
      });

      if (elapsed < FINISH_AT + 220) frame = window.requestAnimationFrame(tick);
    };

    frame = window.requestAnimationFrame(tick);

    const flashTimer = window.setTimeout(() => {
      setFlash(true);
      flashCb.current();
    }, FLASH_AT);
    // Результат показываем в начале обратного полёта, а не после него:
    // шторка выезжает, пока карточки возвращаются на места.
    const backTimer = window.setTimeout(() => backCb.current(), BACK_AT);
    const finishTimer = window.setTimeout(() => finishCb.current(), FINISH_AT);

    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(flashTimer);
      window.clearTimeout(backTimer);
      window.clearTimeout(finishTimer);
    };
  }, [flights, natural, reduced]);

  const stop = (event: SyntheticEvent) => event.stopPropagation();

  return (
    <div
      className="collect-layer"
      aria-hidden="true"
      onPointerDown={stop}
      onPointerUp={stop}
      onClick={stop}
    >
      <div className="collect-scrim" style={dimmed ? { opacity: 0 } : undefined} />

      {flights.map((flight, index) => {
        const { card } = flight;
        return (
          <div
            key={card.task.id}
            className="collect-card"
            ref={(node) => {
              cardEls.current[index] = node;
            }}
            style={{
              left: flight.from.left,
              top: flight.from.top,
              width: natural.width,
              height: natural.height,
              transform: `scale(${flight.from.scale})`,
            }}
          >
            {/* Ровно та же разметка и классы, что у карточки аллеи. */}
            <div className={`hall-card${card.completed ? ' is-done' : ' is-locked'}`}>
              <div className="hall-card__frame">
                {card.completed ? (
                  card.image ? (
                    <img src={card.image} alt="" draggable={false} />
                  ) : (
                    <div className="hall-card__placeholder" aria-hidden="true">
                      🏅
                    </div>
                  )
                ) : (
                  <div className="hall-card__mystery" aria-hidden="true">
                    <span>?</span>
                  </div>
                )}
                {card.completed && card.score !== null && (
                  <span className="hall-card__score">{card.score}%</span>
                )}
              </div>

              <div className="hall-card__body">
                <span className="hall-card__eyebrow">Уровень {card.task.level}</span>
                <span className="hall-card__title">{card.task.title}</span>
                {card.completed ? (
                  <>
                    <span
                      className={`hall-card__praise${
                        card.praise ? '' : ' hall-card__praise--muted'
                      }`}
                    >
                      {card.praise ??
                        (card.manual
                          ? 'Засчитано без фото — по коду подтверждения.'
                          : 'Фото и комментарий пока недоступны.')}
                    </span>
                    <span className="hall-card__date">
                      {card.date || (card.manual ? 'вручную' : 'Дата не сохранилась')}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="hall-card__praise hall-card__praise--muted">
                      Задание ещё впереди.
                    </span>
                    <span className="hall-card__date">Ещё не выполнено</span>
                  </>
                )}
              </div>
            </div>
          </div>
        );
      })}

      <div className="collect-sparks" ref={sparkLayerRef} />
      <div className={`collect-flash${flash ? ' is-on' : ''}`} />
    </div>
  );
}
