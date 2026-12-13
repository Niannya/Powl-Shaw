import "@/styles/reviews.css";

export function WindIllustration() {
  return (
    <svg
      viewBox="0 0 640 246"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="h-auto w-full max-w-[42rem] text-[var(--accent-indigo)]"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <g strokeWidth=".8" opacity=".26">
        <path d="M7 168C117 183 177 50 312 93S534 161 629 64M20 174C141 175 173 73 291 96S510 179 615 88M51 182C172 166 165 83 300 112S514 184 597 114" />
        <path
          d="M36 126Q101 110 159 62M98 103C235-10 251 71 342 58S454 3 485 9M237 45C337 73 388 12 439 12M410 184Q543 178 612 121"
          strokeDasharray="25 6 1 5"
        />
        <path
          className="ps-wind-current"
          d="M14 141C144 130 183 13 301 68S503 194 637 98M65 214C209 201 236 115 336 147S474 189 590 152"
          strokeDasharray="85 9 1 5"
        />
      </g>
      <g strokeWidth=".8" opacity=".48">
        <path d="M81 205h164m-178 0h7m180 0h14m-155 5h107m-69 5h55m21-5h7M70 201h44m100 0h25" />
        <path d="M170 79h10m-5-5v10m158-8h6m-3-3v6m211 83h10m-5-5v10M278 185h6m-3-3v6" />
        <circle cx="214" cy="40" r="2" />
        <circle cx="527" cy="123" r="1.6" />
      </g>
      <g transform="translate(158 160) rotate(-9)" strokeWidth="1.35" fill="var(--bg-sheet)">
        <path d="M-35 29v7a35 9 0 0 0 70 0v-7Z" />
        <ellipse cy="29" rx="35" ry="9" />
        <path d="M-25-28v55c0 9 50 9 50 0v-55Z" />
        <g fill="none" stroke="var(--silk-dawn)">
          {Array.from({ length: 15 }, (_, i) => (
            <path
              key={i}
              transform={"translate(0 " + (i * 3.5 - 25) + ")"}
              d={i % 3 === 0 ? "M-25 1Q-7 12 25 0" : "M-25 0Q0 12 25 1"}
              strokeWidth={i % 4 === 0 ? 1.6 : 0.85}
            />
          ))}
          <path d="M-24-4Q-12 5 25 18M-24 12Q6 10 25-2M-25 19Q-15 25 25 27" strokeWidth=".75" />
        </g>
        <path d="M-35-34v7a35 9 0 0 0 70 0v-7Z" />
        <ellipse cy="-34" rx="35" ry="9" />
        <ellipse cy="-34" rx="28" ry="6" strokeWidth=".65" />
        <ellipse cy="-34" rx="8" ry="2.8" fill="currentColor" />
        <path d="M-31-29v6m4-4v6m4-5v5m-9 55v6m4-4v6m4-5v6m44-65v5m4-6v5m4-6v5" strokeWidth=".7" />
      </g>
      <g stroke="var(--accent-vermilion)" className="ps-wind-string">
        <path
          strokeWidth="1.45"
          d="M142 165C193 168 235 100 281 126C334 156 301 198 281 169C257 134 340 124 393 125"
        />
        <circle cx="393" cy="125" r="2" fill="var(--bg-sheet)" />
        <g className="ps-wind-tip">
          <path
            fill="var(--bg-sheet)"
            strokeWidth="1.3"
            d="M419 104C419 87 437 66 459 56L452 68Q477 39 514 35L506 42Q532 29 571 27Q552 39 538 59L520 63L530 64Q513 86 476 92L488 83Q470 91 459 98L444 96L451 100Q437 105 419 104Z"
          />
          <path
            fill="var(--silk-pulse-glow)"
            stroke="none"
            d="M419 104Q473 72 504 62T571 27Q547 48 538 59L520 63L530 64Q513 86 476 92L488 83Q470 91 459 98L444 96L451 100Q437 105 419 104Z"
          />
          <path strokeWidth="1.8" d="M393 125C449 71 517 72 565 30" />
          <g strokeWidth=".9">
            <path d="M422 100Q426 83 440 72M425 98Q434 76 451 65M430 96Q439 79 451 71M436 93Q445 79 460 66M442 90Q455 72 481 48M450 86Q471 62 489 46M459 82Q481 57 497 44M468 78Q495 52 506 46M477 74Q500 55 521 43M487 71Q511 51 535 37M501 65Q525 47 545 34M515 59Q538 42 555 33" />
            <path d="M424 102Q431 102 438 101M432 98L448 96M439 95Q454 96 463 92M447 92Q464 92 479 85M455 88Q472 88 496 77M465 84Q494 83 509 73M478 78Q505 77 523 67M492 73Q516 70 525 66M500 69L518 64M511 65L535 56M520 60L541 51M532 53L548 43M544 45L554 39" />
          </g>
          <path
            d="M415 107Q425 110 434 108M415 102Q412 94 417 88M459 51Q474 39 500 36M484 96Q502 93 515 85"
            opacity=".55"
            strokeWidth=".7"
          />
        </g>
      </g>
    </svg>
  );
}
