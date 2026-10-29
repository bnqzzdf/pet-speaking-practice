import {
  mouthPoses,
  mouthPoseWeights,
  type LayeredAvatar,
} from "./avatar-pack-format";

export function LayeredAvatarPortrait({
  pack,
  amount,
  onError,
}: {
  pack: LayeredAvatar;
  amount: number;
  onError: () => void;
}) {
  const weights = mouthPoseWeights(amount);
  return (
    <svg
      className="layered-avatar"
      viewBox={`0 0 ${pack.canvas.width} ${pack.canvas.height}`}
      aria-label={pack.name}
      role="img"
    >
      <image
        href={pack.base}
        width={pack.canvas.width}
        height={pack.canvas.height}
        onError={onError}
      />
      <g className="layered-mouth" aria-hidden="true">
        {mouthPoses.map((pose) => (
          <image
            key={pose}
            data-pose={pose}
            href={pack.mouths[pose]}
            x={pack.mouth.x - pack.mouth.width / 2}
            y={pack.mouth.y - pack.mouth.height / 2}
            width={pack.mouth.width}
            height={pack.mouth.height}
            opacity={weights[pose]}
            onError={onError}
          />
        ))}
      </g>
    </svg>
  );
}
