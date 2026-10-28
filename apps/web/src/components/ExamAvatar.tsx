export function ExamAvatar({
  role,
  state,
  level,
}: {
  role: "examiner" | "partner";
  state: string;
  level: number;
}) {
  const talking = state === "speaking",
    mouth = talking ? 3 + Math.min(16, level * 22) : 2;
  return (
    <div
      className={`exam-avatar ${role} ${state}`}
      aria-label={`${role === "examiner" ? "考官" : "搭档"} · ${{ speaking: "正在说话", listening: "正在倾听", thinking: "正在思考", paused: "已暂停", error: "连接中断" }[state] ?? "准备中"}`}
    >
      <div className="avatar-portrait">
        <svg viewBox="0 0 240 260" role="img" aria-hidden="true">
          <circle cx="120" cy="115" r="101" fill="var(--avatar-back)" />
          <path
            d="M37 260v-26q4-55 83-55t83 55v26"
            fill="var(--avatar-shirt)"
          />
          <path d="M103 164h34v40q-17 16-34 0" fill="#d9a384" />
          <ellipse cx="70" cy="119" rx="9" ry="16" fill="#e8b797" />
          <ellipse cx="170" cy="119" rx="9" ry="16" fill="#e8b797" />
          <path
            d="M70 98q0-64 50-64t50 64v34q-3 48-50 52-47-4-50-52Z"
            fill="#f0c3a4"
          />
          <path
            d={
              role === "examiner"
                ? "M67 108V76q4-51 53-49 55 2 55 58v22l-11-20q-35 5-56-30-8 29-33 31Z"
                : "M65 106V72q7-46 54-44 63-4 57 71l-10 12-5-33q-25 11-55-12-13 20-31 17l-3 26Z"
            }
            fill="#3d3030"
          />
          <g className="avatar-eyes">
            <path
              d="M86 108q10-7 20 0m28 0q10-7 20 0"
              stroke="#493b37"
              strokeWidth="3"
              fill="none"
              strokeLinecap="round"
            />
            <ellipse cx="97" cy="121" rx="3.6" ry="4.7" fill="#392c28" />
            <ellipse cx="143" cy="121" rx="3.6" ry="4.7" fill="#392c28" />
          </g>
          <path
            d="m120 123-4 15h8"
            stroke="#c58e70"
            strokeWidth="2"
            fill="none"
            strokeLinecap="round"
          />
          <ellipse
            cx="120"
            cy="156"
            rx={talking ? 9 + level * 3 : 12}
            ry={mouth}
            fill={talking && level > 0.08 ? "#6f3d38" : "#b36d63"}
          />
          {role === "examiner" && (
            <path d="m92 191 28 26 28-26 12 17-40 31-40-31Z" fill="#f6f2e9" />
          )}
        </svg>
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
