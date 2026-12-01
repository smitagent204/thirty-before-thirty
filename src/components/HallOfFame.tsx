import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';
import { TOTAL_POINTS } from '@shared/levels';
import { computePoints } from '@shared/progress';
import { TASKS } from '@shared/tasks';
import type { Task } from '@shared/types';
import { ResultCollect } from './ResultCollect';
import {
  downloadBlob,
  needsShareToSave,
  renderPoster,
  saveToGallery,
  shareBlob,
  type PosterCard,
} from '../lib/poster';

/** Три копии подряд: средняя — рабочая, крайние дают бесшовный переход по кругу. */
const HALL_CARDS = Array.from({ length: 3 }, (_, copy) =>
  TASKS.map((task) => ({ task, copy })),
).flat();

/**
 * Раскладка листа: карточки ложатся на доску вразнобой, но строго по этой
 * карте. Полёт и постер берут одну и ту же, поэтому фото совпадает с доской.
 */
function makePlacement(count: number): number[] {
  const order = Array.from({ length: count }, (_, index) => index);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export interface GalleryEntry {
  image: string | null;
  praise: string | null;
  score: number | null;
  createdAt: string | null;
  manual: boolean;
}

interface HallOfFameProps {
  completed: string[];
  manualCompleted: string[];
  loading: boolean;
  /** В dev-режиме показываем витрину жены. */
  wifeMode?: boolean;
  loadEntry: (task: Task, manual: boolean) => Promise<GalleryEntry>;
  onBack: () => void;
  onOpenTask: (task: Task) => void;
}

function formatDate(value: string | null): string {
  if (!value) return '';
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('ru-RU', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  }).format(date);
}

function HallCard({
  task,
  index,
  completed,
  manual,
  loadEntry,
  onOpenTask,
  onRef,
  onVisualRef,
  scrollRoot,
}: {
  task: Task;
  index: number;
  completed: boolean;
  manual: boolean;
  loadEntry: HallOfFameProps['loadEntry'];
  onOpenTask: (task: Task) => void;
  onRef: (index: number, node: HTMLDivElement | null) => void;
  onVisualRef: (index: number, node: HTMLButtonElement | null) => void;
  scrollRoot: RefObject<HTMLDivElement | null>;
}) {
  const slotRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLButtonElement | null>(null);
  const [entry, setEntry] = useState<GalleryEntry | null>(null);
  const [loading, setLoading] = useState(completed);

  useEffect(() => {
    if (!completed) return;
    const node = slotRef.current;
    if (!node) return;

    let cancelled = false;
    let started = false;
    const start = () => {
      if (started) return;
      started = true;
      setLoading(true);
      loadEntry(task, manual)
        .then((value) => {
          if (!cancelled) setEntry(value);
        })
        .catch(() => {
          if (!cancelled) {
            setEntry({
              image: null,
              praise: null,
              score: null,
              createdAt: null,
              manual,
            });
          }
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    };

    if (typeof IntersectionObserver === 'undefined') {
      start();
      return;
    }

    // Фото грузим только когда карточка подъезжает к экрану: 30 base64-кадров
    // разом тянуть нельзя. Root — сам вьюпорт аллеи, иначе обрезка скроллом
    // съедает запас, и кадр начинает грузиться ровно в момент показа.
    // По горизонтали запас — 2–3 карточки, чтобы быстрый свайп не ждал.
    const observer = new IntersectionObserver(
      (records) => {
        if (records.some((record) => record.isIntersecting)) {
          start();
          observer.disconnect();
        }
      },
      { root: scrollRoot.current ?? null, rootMargin: '0px 900px' },
    );
    observer.observe(node);

    return () => {
      cancelled = true;
      observer.disconnect();
    };
  }, [completed, manual, task, loadEntry, scrollRoot]);

  const date = formatDate(entry?.createdAt ?? null);
  const praise = entry?.praise?.trim();

  return (
    // Слот держит место карточки и точку привязки скролла. Его геометрия не
    // меняется от 3D-трансформации, поэтому scroll-snap всегда попадает в центр.
    <div
      className="hall-card-slot"
      ref={(node) => {
        slotRef.current = node;
        onRef(index, node);
      }}
    >
      <button
        type="button"
        ref={(node) => {
          cardRef.current = node;
          onVisualRef(index, node);
        }}
        className={`hall-card${completed ? ' is-done' : ' is-locked'}`}
        onClick={() => onOpenTask(task)}
        aria-label={`${task.title}. ${
          completed ? 'Выполнено' : 'Ещё не выполнено'
        }. Открыть в списке заданий`}
      >
        <div className="hall-card__frame">
          {completed ? (
            entry?.image ? (
              <img src={entry.image} alt={`${task.title} — выполненное задание`} />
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
          {completed && !loading && entry?.score != null && (
            <span className="hall-card__score">{entry.score}%</span>
          )}
        </div>

        <div className="hall-card__body">
          <span className="hall-card__eyebrow">Уровень {task.level}</span>
          <span className="hall-card__title">{task.title}</span>

          {completed ? (
            <>
              {praise ? (
                <span className="hall-card__praise">{praise}</span>
              ) : (
                <span className="hall-card__praise hall-card__praise--muted">
                  {loading
                    ? 'Загружаем впечатления…'
                    : manual
                      ? 'Засчитано без фото — по коду подтверждения.'
                      : 'Фото и комментарий пока недоступны.'}
                </span>
              )}
              <span className="hall-card__date">
                {date || (loading ? '· · ·' : 'Дата не сохранилась')}
              </span>
            </>
          ) : (
            <>
              <span className="hall-card__praise hall-card__praise--muted">
                Задание ещё впереди. Нажми, чтобы найти его в списке.
              </span>
              <span className="hall-card__date">Ещё не выполнено</span>
            </>
          )}
        </div>
      </button>
    </div>
  );
}

export function HallOfFame({
  completed,
  manualCompleted,
  loading,
  wifeMode,
  loadEntry,
  onBack,
  onOpenTask,
}: HallOfFameProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  /** Слоты: статичная геометрия для замеров и scroll-snap. */
  const slotRefs = useRef<Array<HTMLDivElement | null>>([]);
  /** Карточки внутри слотов: их двигает coverflow-трансформация. */
  const cardRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const initialised = useRef(false);
  /** Кэшируем сразу промис: три копии не должны тянуть одно фото параллельно. */
  const cacheRef = useRef(new Map<string, Promise<GalleryEntry>>());
  /** Последние записанные стили — не трогаем DOM, если ничего не изменилось. */
  const paintedRef = useRef(new Map<HTMLElement, string>());

  // Сборка постера: сначала подтягиваем все карточки, потом анимация и файл.
  const [collecting, setCollecting] = useState(false);
  const [collect, setCollect] = useState<{
    cards: PosterCard[];
    sources: Array<DOMRect | null>;
    /** Натуральный размер карточки аллеи: полёт масштабирует её целиком. */
    natural: { width: number; height: number };
    /** placement[ячейка] = индекс карточки: общая раскладка полёта и постера. */
    placement: number[];
  } | null>(null);
  const [poster, setPoster] = useState<{ blob: Blob; url: string } | null>(null);
  const [posterError, setPosterError] = useState<string | null>(null);
  const [posterOpen, setPosterOpen] = useState(false);
  const [posterNote, setPosterNote] = useState<string | null>(null);
  const posterUrlRef = useRef<string | null>(null);
  /**
   * Пока открыт слой сбора или шторка постера, тапы по координатам не должны
   * доставать до карточек под ним: у аллеи свои слушатели на window.
   */
  const overlayBusyRef = useRef(false);
  overlayBusyRef.current = Boolean(collecting || collect || posterOpen);

  /**
   * Пока открыт слой сбора или шторка постера, страница под ними не должна
   * скроллиться. На iOS `overflow: hidden` на body не держит палец, поэтому
   * фиксируем body и возвращаем прокрутку на место при закрытии.
   */
  const overlayLocked = Boolean(collecting || collect || posterOpen);
  useEffect(() => {
    if (!overlayLocked) return;
    const { body } = document;
    const scrollY = window.scrollY;
    const prev = {
      position: body.style.position,
      top: body.style.top,
      left: body.style.left,
      right: body.style.right,
      width: body.style.width,
      overflow: body.style.overflow,
    };
    body.style.position = 'fixed';
    body.style.top = `-${scrollY}px`;
    body.style.left = '0';
    body.style.right = '0';
    body.style.width = '100%';
    body.style.overflow = 'hidden';

    return () => {
      body.style.position = prev.position;
      body.style.top = prev.top;
      body.style.left = prev.left;
      body.style.right = prev.right;
      body.style.width = prev.width;
      body.style.overflow = prev.overflow;
      window.scrollTo(0, scrollY);
    };
  }, [overlayLocked]);

  useEffect(() => {
    return () => {
      if (posterUrlRef.current) URL.revokeObjectURL(posterUrlRef.current);
    };
  }, []);

  const startCollect = async () => {
    if (collecting || collect || posterOpen) return;
    setCollecting(true);
    setPosterNote(null);
    setPosterError(null);
    if (poster) {
      if (posterUrlRef.current) URL.revokeObjectURL(posterUrlRef.current);
      posterUrlRef.current = null;
      setPoster(null);
    }
    try {
      /**
       * Точки вылета — те копии карточки, которые сейчас реально видно.
       * Карусель бесшовная: слева от центра может стоять карточка из первой
       * копии (например, последнее задание), и брать за неё среднюю копию
       * нельзя — она окажется у правого края, и карточка «исчезнет».
       */
      const vw = window.innerWidth;
      const sources = TASKS.map((_, index) => {
        let best: DOMRect | null = null;
        let bestDistance = Number.POSITIVE_INFINITY;

        for (const copy of [0, 1, 2]) {
          const slotIndex = copy * TASKS.length + index;
          const cardRect = cardRefs.current[slotIndex]?.getBoundingClientRect();
          const rect =
            cardRect && cardRect.width > 1
              ? cardRect
              : slotRefs.current[slotIndex]?.getBoundingClientRect() ?? null;
          if (!rect || rect.width < 2) continue;

          const center = rect.left + rect.width / 2;
          const visible = rect.left + rect.width > 0 && rect.left < vw;
          // Видимые важнее: среди них берём ближайшую к центру экрана.
          const distance = (visible ? 0 : vw * 10) + Math.abs(center - vw / 2);
          if (distance < bestDistance) {
            bestDistance = distance;
            best = rect;
          }
        }

        return best ?? slotRefs.current[TASKS.length + index]?.getBoundingClientRect() ?? null;
      });

      const cards = await Promise.all(
        TASKS.map(async (task): Promise<PosterCard> => {
          const done = completed.includes(task.id);
          const manual = manualCompleted.includes(task.id);
          let entry: GalleryEntry | null = null;
          if (done) {
            try {
              entry = await loadEntryCached(task, manual);
            } catch {
              entry = null;
            }
          }
          return {
            task,
            image: entry?.image ?? null,
            praise: entry?.praise ?? null,
            score: entry?.score ?? null,
            completed: done,
            manual,
            date: formatDate(entry?.createdAt ?? null),
          };
        }),
      );

      // Размер карточки знаем по слоту: у него нет 3D-трансформации.
      const slot = slotRefs.current[TASKS.length];
      const natural = slot
        ? { width: slot.offsetWidth, height: slot.offsetHeight }
        : { width: 300, height: 440 };

      setCollect({ cards, sources, natural, placement: makePlacement(cards.length) });
    } catch {
      setPosterNote('Не удалось собрать карточки. Попробуй ещё раз.');
    } finally {
      setCollecting(false);
    }
  };

  const makePoster = async (cards: PosterCard[]) => {
    setPosterError(null);
    try {
      const blob = await renderPoster(cards, {
        points: computePoints(completed),
        totalPoints: TOTAL_POINTS,
        completedCount: cards.filter((card) => card.completed).length,
        totalTasks: TASKS.length,
      });
      if (posterUrlRef.current) URL.revokeObjectURL(posterUrlRef.current);
      const url = URL.createObjectURL(blob);
      posterUrlRef.current = url;
      setPoster({ blob, url });
    } catch {
      setPosterError('Не удалось нарисовать постер. Попробуй ещё раз.');
    }
  };

  /** Вспышка: карточки уже в сетке — начинаем рисовать лист (один раз). */
  const posterJobRef = useRef(false);
  const flashCollect = () => {
    if (!collect || posterJobRef.current) return;
    posterJobRef.current = true;
    // Постер рисует карточки по порядку ячеек — ровно как они легли в полёте.
    const laidOut = collect.placement.map((cardIndex) => collect.cards[cardIndex]);
    void makePoster(laidOut).finally(() => {
      posterJobRef.current = false;
    });
  };

  /** Шторка выезжает, пока карточки возвращаются на места, — без паузы. */
  const revealPoster = () => {
    setPosterNote(null);
    setPosterOpen(true);
  };

  const finishCollect = () => {
    setCollect(null);
  };

  const posterFileName = `30-do-30-${new Date().toISOString().slice(0, 10)}.jpg`;

  const savePoster = async () => {
    if (!poster) return;
    // На iPhone ссылка с download открывает картинку вместо сохранения —
    // идём через системную шторку, где есть «Сохранить изображение».
    if (needsShareToSave()) {
      try {
        const shared = await saveToGallery(poster.blob, posterFileName);
        if (shared) {
          setPosterNote('Выбери «Сохранить изображение» — постер окажется в «Фото».');
          return;
        }
      } catch {
        // Шторку закрыли, не сохранив, — это не ошибка.
        return;
      }
    }
    downloadBlob(poster.blob, posterFileName);
    setPosterNote('Файл сохранён. Если он не появился — проверь «Загрузки» или галерею.');
  };

  const sharePoster = async () => {
    if (!poster) return;
    try {
      const shared = await shareBlob(poster.blob, posterFileName);
      if (!shared) {
        downloadBlob(poster.blob, posterFileName);
        setPosterNote('Системное «Поделиться» здесь недоступно — сохранил файл.');
      }
    } catch {
      // Пользователь закрыл системное окно — это не ошибка.
    }
  };

  const loadEntryCached = useCallback(
    (task: Task, manual: boolean): Promise<GalleryEntry> => {
      const cached = cacheRef.current.get(task.id);
      if (cached) return cached;
      const request = loadEntry(task, manual).catch((error: unknown) => {
        cacheRef.current.delete(task.id);
        throw error;
      });
      cacheRef.current.set(task.id, request);
      return request;
    },
    [loadEntry],
  );

  const lastOpenRef = useRef(0);

  /** Единая точка входа: тап и click не должны открыть задание дважды. */
  const openTask = useCallback(
    (task: Task) => {
      const now = Date.now();
      if (now - lastOpenRef.current < 700) return;
      lastOpenRef.current = now;
      onOpenTask(task);
    },
    [onOpenTask],
  );

  const updateCards = () => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    // Считаем по layout-координатам, а не по getBoundingClientRect: у карточек
    // уже есть 3D-трансформация, и её нельзя подмешивать в расчёт смещения.
    const center = viewport.scrollLeft + viewport.clientWidth / 2;

    slotRefs.current.forEach((slot, index) => {
      const card = cardRefs.current[index];
      if (!slot || !card) return;
      const offset = (slot.offsetLeft + slot.offsetWidth / 2 - center) / slot.offsetWidth;
      const distance = Math.min(Math.abs(offset), 2);
      const rotate = Math.max(-32, Math.min(32, -offset * 26));
      const depth = -distance * 46;
      const scale = 1 - distance * 0.075;
      const lift = distance * distance * 7;
      const opacity = Math.max(0.42, 1 - distance * 0.3);
      const zIndex = 100 - Math.round(distance * 10);
      // Дальние карточки всё равно обрезаны вьюпортом. Убираем их из отрисовки:
      // место держит слот, поэтому десятки 3D-слоёв не нагружают скролл.
      const hidden = Math.abs(offset) > 2.6;

      const transform = `translate3d(0, ${lift}px, ${depth}px) rotateY(${rotate}deg) scale(${scale})`;
      const painted = `${transform}|${opacity}|${zIndex}|${hidden}`;
      if (paintedRef.current.get(card) === painted) return;
      paintedRef.current.set(card, painted);

      card.style.transform = transform;
      card.style.opacity = String(opacity);
      card.style.zIndex = String(zIndex);
      card.style.display = hidden ? 'none' : '';
    });
  };

  useEffect(() => {
    if (loading) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    let frame = 0;
    let settle = 0;

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        updateCards();
      });
    };

    const nearestIndex = () => {
      const center = viewport.scrollLeft + viewport.clientWidth / 2;
      let nearest = 0;
      let best = Number.POSITIVE_INFINITY;
      slotRefs.current.forEach((slot, index) => {
        if (!slot) return;
        const distance = Math.abs(slot.offsetLeft + slot.offsetWidth / 2 - center);
        if (distance < best) {
          best = distance;
          nearest = index;
        }
      });
      return nearest;
    };

    /** Какое `scrollLeft` поставит карточку ровно по центру. */
    const centeredLeft = (slot: HTMLElement) =>
      Math.max(
        0,
        Math.min(
          viewport.scrollWidth - viewport.clientWidth,
          slot.offsetLeft - (viewport.clientWidth - slot.offsetWidth) / 2,
        ),
      );

    // Бесшовный круг: доехали до крайней копии — тихо перепрыгиваем на такую же
    // карточку в средней. Визуально ничего не меняется, но скролл не упирается.
    const recenter = () => {
      const first = slotRefs.current[0];
      const middle = slotRefs.current[TASKS.length];
      if (!first || !middle) return;
      const setWidth = middle.offsetLeft - first.offsetLeft;
      if (setWidth <= 0) return;

      const index = nearestIndex();
      if (index < TASKS.length) viewport.scrollLeft += setWidth;
      else if (index >= TASKS.length * 2) viewport.scrollLeft -= setWidth;
      else return;

      schedule();
    };

    const reduceMotion = () =>
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Когда палец/колесо отпустили, доводим карточку до центра сами. CSS
    // scroll-snap на десктопе иногда бросает скролл между двумя карточками,
    // а при быстром флинге — не докручивает до ближайшей.
    const settleScroll = () => {
      const slot = slotRefs.current[nearestIndex()];
      if (!slot) return;
      const target = centeredLeft(slot);

      if (Math.abs(viewport.scrollLeft - target) > 0.75) {
        viewport.scrollTo({
          left: target,
          behavior: reduceMotion() ? 'auto' : 'smooth',
        });
        return;
      }

      recenter();
    };

    const onScroll = () => {
      schedule();
      if (settle) window.clearTimeout(settle);
      settle = window.setTimeout(settleScroll, 170);
    };

    // В WKWebView (Telegram на iOS) click по карточке внутри 3D-скроллера часто
    // не доходит до кнопки вообще или приходит на соседнюю копию. Поэтому тап
    // распознаём по pointer-событиям, а карточку ищем по геометрии слотов,
    // а не по DOM-цели события.
    let tap: { x: number; y: number; at: number } | null = null;

    const insideViewport = (x: number, y: number) => {
      const rect = viewport.getBoundingClientRect();
      return x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
    };

    const onPointerDown = (event: PointerEvent) => {
      if (overlayBusyRef.current) return;
      if (event.pointerType === 'mouse') return;
      if (!insideViewport(event.clientX, event.clientY)) return;
      tap = { x: event.clientX, y: event.clientY, at: Date.now() };
    };

    const onPointerUp = (event: PointerEvent) => {
      if (overlayBusyRef.current) return;
      if (event.pointerType === 'mouse') return;
      const start = tap;
      tap = null;
      if (!start) return;
      // Палец проехал — это свайп по ленте, а не нажатие.
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 12) return;
      if (Date.now() - start.at > 900) return;

      for (let index = 0; index < slotRefs.current.length; index += 1) {
        const slot = slotRefs.current[index];
        if (!slot) continue;
        const rect = slot.getBoundingClientRect();
        if (
          event.clientX >= rect.left &&
          event.clientX <= rect.right &&
          event.clientY >= rect.top &&
          event.clientY <= rect.bottom
        ) {
          const card = HALL_CARDS[index];
          if (card) openTask(card.task);
          return;
        }
      }
    };

    const onPointerCancel = () => {
      tap = null;
    };

    // Начинаем с первой карточки первого уровня в средней копии.
    if (!initialised.current) {
      initialised.current = true;
      const first = slotRefs.current[TASKS.length];
      if (first) viewport.scrollLeft = centeredLeft(first);
    }

    updateCards();
    viewport.addEventListener('scroll', onScroll, { passive: true });
    // Слушаем на window: если WKWebView из-за 3D-трансформации промахнётся
    // целью события, тап всё равно будет пойман и сопоставлен по координатам.
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    window.addEventListener('pointerup', onPointerUp, { passive: true });
    window.addEventListener('pointercancel', onPointerCancel);
    window.addEventListener('resize', schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      if (settle) window.clearTimeout(settle);
      viewport.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointerup', onPointerUp);
      window.removeEventListener('pointercancel', onPointerCancel);
      window.removeEventListener('resize', schedule);
    };
  }, [loading, completed, openTask]);

  const doneCount = TASKS.filter((task) => completed.includes(task.id)).length;

  return (
    <div className="hall">
      <div className="hall__head">
        <button
          type="button"
          className="hall__back"
          onClick={onBack}
          aria-label="Вернуться к списку заданий"
        >
          ←
        </button>
        <div>
          <h2 className="hall__title">Аллея славы</h2>
          <p className="hall__sub">
            {loading ? 'Загружаем прогресс…' : `${doneCount} из ${TASKS.length} заданий`}
            {wifeMode && !loading ? ' · прогресс жены' : ''}
          </p>
        </div>
      </div>

      {loading ? (
        <div className="hall__loading">
          <span className="checking__spinner" aria-hidden="true" />
          <span>Собираем витрину…</span>
        </div>
      ) : (
        <div
          className={`hall__viewport${collect ? ' is-collecting' : ''}`}
          ref={viewportRef}
        >
          <div className="hall__track">
            {HALL_CARDS.map(({ task, copy }, index) => (
              <HallCard
                key={`${copy}-${task.id}`}
                task={task}
                index={index}
                completed={completed.includes(task.id)}
                manual={manualCompleted.includes(task.id)}
                loadEntry={loadEntryCached}
                onOpenTask={openTask}
                scrollRoot={viewportRef}
                onRef={(cardIndex, node) => {
                  slotRefs.current[cardIndex] = node;
                }}
                onVisualRef={(cardIndex, node) => {
                  cardRefs.current[cardIndex] = node;
                }}
              />
            ))}
          </div>
        </div>
      )}

      {!loading && (
        <div className="hall__save">
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => void startCollect()}
            disabled={collecting}
          >
            {collecting ? 'Собираем карточки…' : '📸 Сохранить результат'}
          </button>
          {(posterNote || posterError) && (
            <p className="hall__save-note">{posterError ?? posterNote}</p>
          )}
        </div>
      )}

      <div className="hall__footer">
        <button type="button" className="btn" onClick={onBack}>
          Вернуться к заданиям
        </button>
      </div>

      {collecting && (
        <div className="collect-loading" role="status">
          <span className="checking__spinner" aria-hidden="true" />
          <span>Собираем 30 карточек…</span>
        </div>
      )}

      {collect && (
        <ResultCollect
          cards={collect.cards}
          sources={collect.sources}
          natural={collect.natural}
          placement={collect.placement}
          onFlash={flashCollect}
          onBack={revealPoster}
          onFinish={finishCollect}
          dimmed={posterOpen}
        />
      )}

      {posterOpen && (
        <div
          className="poster-sheet"
          role="dialog"
          aria-modal="true"
          aria-label="Сохранение результата"
        >
          <div className="scrim" onClick={() => setPosterOpen(false)} />
          <div className="poster-sheet__card">
            <div className="sheet__handle" />
            <h3 className="poster-sheet__title">Твой результат</h3>
            <p className="poster-sheet__hint">
              Лист A4, 300 dpi — читается и на печати, и в телефоне. Если кнопка не
              сработала, удерживай превью и выбери «Сохранить изображение».
            </p>

            {poster ? (
              <img
                className="poster-sheet__preview"
                src={poster.url}
                alt="Постер с карточками аллеи славы"
              />
            ) : (
              <div className="poster-sheet__loading">
                <span className="checking__spinner" aria-hidden="true" />
                <span>{posterError ?? 'Рисуем постер…'}</span>
              </div>
            )}

            <div className="poster-sheet__actions">
              <button
                type="button"
                className="btn btn--sm"
                disabled={!poster}
                onClick={() => void savePoster()}
              >
                Сохранить
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                disabled={!poster}
                onClick={() => void sharePoster()}
              >
                Поделиться
              </button>
            </div>

            {posterNote && <p className="poster-sheet__note">{posterNote}</p>}

            <button
              type="button"
              className="btn btn--ghost btn--sm"
              style={{ marginTop: 8 }}
              onClick={() => setPosterOpen(false)}
            >
              Закрыть
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
