type IconName =
  "mic" | "play" | "pause" | "arrow" | "check" | "expand" | "reload";

const paths: Record<IconName, string> = {
  mic: "M12 15a3 3 0 0 0 3-3V6a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm-6-4v1a6 6 0 0 0 12 0v-1M12 18v3m-3 0h6",
  play: "m9 5 11 7-11 7V5Z",
  pause: "M9 5v14M15 5v14",
  arrow: "M4 12h15m-6-6 6 6-6 6",
  check: "m5 12 4 4L19 6",
  expand: "M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5",
  reload: "M20 7v5h-5M4 17v-5h5M6 7a7 7 0 0 1 12-1l2 3M4 15l2 3a7 7 0 0 0 12-1",
};

export function Icon({ name }: { name: IconName }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="icon"
    >
      <path d={paths[name]} />
    </svg>
  );
}

export function VersionNote() {
  return (
    <details className="version-note">
      <summary>关于本地版</summary>
      <p>
        本机模式使用演示搭档。API
        模式会发送文字和录音至已配置的服务，当前仅供成人或虚构数据测试。设备朗读尚未听审，不提供正式评分。
      </p>
    </details>
  );
}

export const parts = [
  { id: 1, title: "听题回答" },
  { id: 2, title: "图片描述" },
  { id: 3, title: "一起讨论" },
  { id: 4, title: "延伸交流" },
];
