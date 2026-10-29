import { useEffect, useRef, useState, type CSSProperties } from "react";
import type {
  AvatarChoice,
  AvatarKind,
  AvatarRole,
} from "./avatar-preferences";
import { mouthGeometry, smoothSpeech, speechTarget } from "./avatar-motion";
import { LayeredAvatarPortrait } from "./LayeredAvatarPortrait";
import type { LayeredAvatar } from "./avatar-pack-format";

function useSpeechMotion(level: number, speaking: boolean, enabled: boolean) {
  const [amount, setAmount] = useState(0);
  const [reduced, setReduced] = useState(
    () => window.matchMedia("(prefers-reduced-motion: reduce)").matches,
  );
  const input = useRef(level);
  input.current = level;
  useEffect(() => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);
  useEffect(() => {
    if (!speaking || !enabled || reduced) {
      setAmount(0);
      return;
    }
    let frame = 0,
      current = 0,
      open = false,
      previous = performance.now();
    const tick = (now: number) => {
      const target = speechTarget(input.current, open);
      open = target > 0;
      current = smoothSpeech(current, target, Math.min(100, now - previous));
      previous = now;
      setAmount(current);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [speaking, enabled, reduced]);
  return speaking && enabled && !reduced ? amount : 0;
}

export function AvatarPortrait({
  kind,
  amount = 0,
}: {
  kind: AvatarKind;
  amount?: number;
}) {
  const cat = kind === "cat",
    robot = kind === "robot",
    friend = kind === "friend";
  const mouth = mouthGeometry(amount);
  return (
    <svg viewBox="0 0 240 260" aria-hidden="true">
      <circle
        cx="120"
        cy="120"
        r="103"
        fill={
          cat ? "#f4e7d2" : robot ? "#e0edf0" : friend ? "#f1e4dc" : "#e5ecdf"
        }
      />
      {robot ? (
        <>
          <path d="M66 258v-39q0-28 54-28t54 28v39" fill="#7aa7ae" />
          <rect x="98" y="173" width="44" height="29" rx="12" fill="#9bbcc0" />
          <path
            d="M120 48V34"
            stroke="#7b9da5"
            strokeWidth="6"
            strokeLinecap="round"
          />
          <circle cx="120" cy="29" r="8" fill="#e8b96e" />
          <rect x="52" y="95" width="20" height="43" rx="10" fill="#7aa7ae" />
          <rect x="168" y="95" width="20" height="43" rx="10" fill="#7aa7ae" />
          <rect x="65" y="51" width="110" height="132" rx="42" fill="#bad6d7" />
          <rect x="75" y="72" width="90" height="98" rx="31" fill="#f5f7ed" />
          <circle cx="120" cy="223" r="9" fill="#f2cc85" />
        </>
      ) : cat ? (
        <>
          <path d="M57 260v-30q0-42 63-42t63 42v30" fill="#ce9b66" />
          <path d="M88 260v-36q0-27 32-27t32 27v36" fill="#fff0d9" />
          <path
            d="M67 95 61 40q24 2 43 29m32 0q19-27 43-29l-6 55"
            fill="#d9a76b"
            stroke="#d9a76b"
            strokeWidth="9"
            strokeLinejoin="round"
          />
          <path d="m71 55 5 30 17-12m54 0 17 12 5-30" fill="#e5b2a0" />
          <path
            d="M63 112q0-55 57-55t57 55v18q-1 55-57 55t-57-55Z"
            fill="#e8bd82"
          />
          <path
            d="m107 61 5 18m21-18-5 18"
            stroke="#bf8954"
            strokeWidth="6"
            strokeLinecap="round"
          />
          <ellipse cx="120" cy="148" rx="34" ry="28" fill="#fff0d9" />
          <path
            d="m114 134 6 5 6-5"
            fill="#b57c70"
            stroke="#b57c70"
            strokeWidth="3"
            strokeLinejoin="round"
          />
          <path
            d="m66 137-17-3m17 13-17 3m125-13 17-3m-17 13 17 3"
            stroke="#bd905e"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </>
      ) : (
        <>
          <path
            d="M39 260v-26q4-47 81-47t81 47v26"
            fill={friend ? "#bc8673" : "#7e9581"}
          />
          {!friend && (
            <path
              d="M66 125V82q0-54 54-54t54 54v113q-54 20-108 0Z"
              fill="#59443b"
            />
          )}
          <path d="M104 168h32v33q-16 14-32 0" fill="#dfae92" />
          <ellipse cx="72" cy="121" rx="9" ry="14" fill="#e8b99c" />
          <ellipse cx="168" cy="121" rx="9" ry="14" fill="#e8b99c" />
          <path
            d="M73 99q0-57 47-57t47 57v34q-3 44-47 48-44-4-47-48Z"
            fill="#f2cdb2"
          />
          <path
            d={
              friend
                ? "M67 107V77q1-47 52-48 58-1 55 68l-9 9-5-27q-26 9-47-19-11 23-37 29l-2 19Z"
                : "M68 109V80q0-53 53-52 54 1 52 61l-8 20-6-29q-28 1-44-24-10 29-39 34l-2 19Z"
            }
            fill={friend ? "#685044" : "#59443b"}
          />
          {!friend && (
            <path d="m97 196 23 15 23-15 9 13-32 25-32-25Z" fill="#f7f2e8" />
          )}
          {friend && (
            <path
              d="M103 200q17 14 34 0"
              fill="none"
              stroke="#f3dfcb"
              strokeWidth="5"
            />
          )}
          <path
            d="m120 126-3 10h6"
            stroke="#d4a58b"
            strokeWidth="2"
            fill="none"
            strokeLinecap="round"
          />
        </>
      )}
      {!robot && (
        <path
          d="M86 107q10-4 20 0m28 0q10-4 20 0"
          stroke={cat ? "#a87849" : "#70564a"}
          strokeWidth="2.5"
          fill="none"
          strokeLinecap="round"
        />
      )}
      <g className="avatar-eyes">
        <ellipse cx="97" cy="121" rx={robot ? 5 : 4.3} ry="6" fill="#493c36" />
        <ellipse cx="143" cy="121" rx={robot ? 5 : 4.3} ry="6" fill="#493c36" />
        <circle cx="98" cy="119" r="1.4" fill="#fffaf0" />
        <circle cx="144" cy="119" r="1.4" fill="#fffaf0" />
      </g>
      <g fill={robot ? "#d6ddd1" : "#e6a69a"} opacity="0.45">
        <ellipse cx="88" cy="139" rx="9" ry="4" />
        <ellipse cx="152" cy="139" rx="9" ry="4" />
      </g>
      <path
        className="avatar-mouth"
        d={mouth.path}
        fill="#925f57"
        stroke="#925f57"
        strokeWidth="2.3"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function ExamAvatar({
  role,
  state,
  level,
  choice,
  motion = true,
}: {
  role: AvatarRole;
  state: string;
  level: number;
  choice?: AvatarChoice;
  motion?: boolean;
}) {
  const selected = choice ?? {
    kind: role === "examiner" ? "teacher" : "friend",
  };
  const custom = selected.kind === "custom" && !!selected.image;
  const layered = selected.kind === "layered" && !!selected.pack;
  const speaking = state === "speaking";
  const amount = useSpeechMotion(level, speaking, motion);
  const [failedImage, setFailedImage] = useState<string>();
  const [failedPack, setFailedPack] = useState<LayeredAvatar>();
  const active = speaking && Number.isFinite(level) && level > 0.025;
  return (
    <div
      className={`exam-avatar ${role} ${state}${!motion ? " avatar-static" : ""}${active ? " voice-active" : ""}`}
      aria-label={`${role === "examiner" ? "考官" : "搭档"} · ${{ speaking: "正在说话", listening: "正在倾听", thinking: "正在思考", paused: "已暂停", error: "连接中断" }[state] ?? "准备中"}`}
    >
      <div
        className={`avatar-portrait${custom ? " avatar-custom" : ""}${layered ? " avatar-layered" : ""}`}
        style={{ "--voice-level": amount } as CSSProperties}
      >
        {layered && selected.pack && failedPack !== selected.pack ? (
          <LayeredAvatarPortrait
            pack={selected.pack}
            amount={amount}
            onError={() => setFailedPack(selected.pack)}
          />
        ) : custom && failedImage !== selected.image ? (
          <img
            src={selected.image}
            alt="自定义形象"
            onError={() => setFailedImage(selected.image)}
          />
        ) : (
          <AvatarPortrait
            kind={
              selected.kind === "custom" || selected.kind === "layered"
                ? "friend"
                : selected.kind
            }
            amount={custom || layered ? 0 : amount}
          />
        )}
      </div>
      <span className="avatar-name">
        {role === "examiner" ? "考官" : "搭档"}
      </span>
      <div className="avatar-presence" aria-hidden="true">
        <i />
        <i />
        <i />
      </div>
    </div>
  );
}
