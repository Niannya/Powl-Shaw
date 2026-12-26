import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";

const WIDTH = 400;
const HEIGHT = 600;
const MAX_ZOOM = 4;

type Frame = Readonly<{ zoom: number; x: number; y: number }>;
const centered: Frame = { zoom: 1, x: 0, y: 0 };

function scaleFor(image: HTMLImageElement, zoom: number) {
  return Math.max(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight) * zoom;
}

// Keep offsets in output pixels so pointer, keyboard and export share one frame.
function constrain(image: HTMLImageElement, frame: Frame): Frame {
  const scale = scaleFor(image, frame.zoom);
  const limitX = Math.max(0, (image.naturalWidth * scale - WIDTH) / 2);
  const limitY = Math.max(0, (image.naturalHeight * scale - HEIGHT) / 2);
  return {
    zoom: frame.zoom,
    x: Math.max(-limitX, Math.min(limitX, frame.x)),
    y: Math.max(-limitY, Math.min(limitY, frame.y)),
  };
}

export default function CoverCrop({
  file,
  onApply,
  onCancel,
  onRestore,
}: Readonly<{
  file: File;
  onApply: (url: string) => void;
  onCancel: () => void;
  onRestore: () => void;
}>) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const drag = useRef<{ id: number; left: number; top: number } | null>(null);
  const [image, setImage] = useState<HTMLImageElement | null>(null);
  const [frame, setFrame] = useState(centered);
  const [error, setError] = useState(false);

  useEffect(() => {
    let active = true;
    let url: string | undefined;
    const source = new Image();
    async function decode() {
      url = URL.createObjectURL(file);
      // Use the photo's stored orientation for both natural dimensions and drawImage.
      source.style.imageOrientation = "from-image";
      source.src = url;
      await source.decode();
      if (!active) return;
      if (
        ![source.naturalWidth, source.naturalHeight].every(
          (size) => Number.isSafeInteger(size) && size > 0,
        )
      ) {
        throw new Error();
      }
      setImage(source);
      canvas.current?.focus();
    }
    void decode().catch(() => {
      if (active) setError(true);
    });
    return () => {
      active = false;
      source.removeAttribute("src");
      if (url) URL.revokeObjectURL(url);
    };
  }, [file]);

  useLayoutEffect(() => {
    if (!image) return;
    const context = canvas.current?.getContext("2d");
    if (!context) {
      setError(true);
      return;
    }
    const scale = scaleFor(image, frame.zoom);
    const w = WIDTH / scale;
    const h = HEIGHT / scale;
    try {
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.clearRect(0, 0, WIDTH, HEIGHT);
      context.drawImage(
        image,
        (image.naturalWidth - w) / 2 - frame.x / scale,
        (image.naturalHeight - h) / 2 - frame.y / scale,
        w,
        h,
        0,
        0,
        WIDTH,
        HEIGHT,
      );
    } catch {
      setError(true);
    }
  }, [frame, image]);

  function pan(dx: number, dy: number) {
    if (!image) return;
    setFrame((old) => constrain(image, { ...old, x: old.x + dx, y: old.y + dy }));
  }

  function apply() {
    try {
      const url = canvas.current?.toDataURL("image/png");
      if (!url?.startsWith("data:image/png;base64,")) throw new Error();
      onApply(url);
    } catch {
      setError(true);
    }
  }

  return (
    <div className="ps-ui-label flex flex-col gap-3 text-[12px] text-[var(--ink-secondary)]">
      {error ? (
        <p role="alert" className="m-0 text-[var(--accent-vermilion-ink)]">
          无法使用这张图片，请换一张。
        </p>
      ) : (
        <>
          <p id="cover-crop-help" role="status" className="m-0 text-center">
            {image ? "拖动图片或按方向键调整位置" : "正在读取图片…"}
          </p>
          <canvas
            ref={canvas}
            width={WIDTH}
            height={HEIGHT}
            tabIndex={0}
            role="group"
            aria-label="调整封面位置"
            aria-describedby="cover-crop-help"
            aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
            className="mx-auto block aspect-[2/3] h-auto w-[min(100%,260px,32dvh)] cursor-grab touch-none bg-[var(--bg-whisper)] outline-1 outline-[var(--border-control)] select-none focus-visible:outline-2 focus-visible:outline-[var(--accent-vermilion)] active:cursor-grabbing"
            onPointerDown={(event) => {
              if (!image || event.button !== 0 || drag.current) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              drag.current = { id: event.pointerId, left: event.clientX, top: event.clientY };
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start || start.id !== event.pointerId) return;
              const { width, height } = event.currentTarget.getBoundingClientRect();
              if (!width || !height) return;
              pan(
                ((event.clientX - start.left) * WIDTH) / width,
                ((event.clientY - start.top) * HEIGHT) / height,
              );
              start.left = event.clientX;
              start.top = event.clientY;
            }}
            onLostPointerCapture={(event) => {
              if (drag.current?.id === event.pointerId) drag.current = null;
            }}
            onKeyDown={(event) => {
              const step = event.shiftKey ? 20 : 4;
              const dx = event.key === "ArrowLeft" ? -step : event.key === "ArrowRight" ? step : 0;
              const dy = event.key === "ArrowUp" ? -step : event.key === "ArrowDown" ? step : 0;
              if (!dx && !dy) return;
              event.preventDefault();
              pan(dx, dy);
            }}
          />
          <div className="flex items-center gap-3">
            <label htmlFor="cover-zoom" className="shrink-0 tabular-nums">
              缩放 {Math.round(frame.zoom * 100)}%
            </label>
            <input
              id="cover-zoom"
              type="range"
              className="ps-range min-w-0 flex-1"
              min={1}
              max={MAX_ZOOM}
              step={0.01}
              value={frame.zoom}
              aria-valuetext={`${Math.round(frame.zoom * 100)}%`}
              style={
                { "--range-pct": `${((frame.zoom - 1) / (MAX_ZOOM - 1)) * 100}%` } as CSSProperties
              }
              disabled={!image}
              onChange={(event) => {
                if (!image) return;
                const zoom = event.currentTarget.valueAsNumber;
                setFrame((old) =>
                  constrain(image, {
                    zoom,
                    x: (old.x * zoom) / old.zoom,
                    y: (old.y * zoom) / old.zoom,
                  }),
                );
              }}
            />
            <button
              type="button"
              className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer border-0 bg-transparent text-[var(--ink-primary)]"
              onClick={() => setFrame(centered)}
            >
              居中
            </button>
          </div>
        </>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-hair)] pt-2">
        <button
          type="button"
          className="ps-ui-label mr-auto min-h-[44px] cursor-pointer border-0 bg-transparent text-[var(--ink-secondary)]"
          onClick={onRestore}
        >
          恢复原封面
        </button>
        <button
          type="button"
          className="ps-ui-label min-h-[44px] min-w-[44px] cursor-pointer border-0 bg-transparent text-[var(--ink-secondary)]"
          onClick={onCancel}
        >
          取消
        </button>
        {!error && (
          <button type="button" className="ps-arictia-btn" disabled={!image} onClick={apply}>
            使用封面
          </button>
        )}
      </div>
    </div>
  );
}
