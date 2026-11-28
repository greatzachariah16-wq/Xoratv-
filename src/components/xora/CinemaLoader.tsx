import { cn } from "@/lib/utils";

export interface CinemaLoaderProps {
  stage: "resolving" | "starting";
  title?: string;
  variant?: "stage" | "overlay";
  className?: string;
}

export function CinemaLoader({
  stage,
  title,
  variant = "stage",
  className,
}: CinemaLoaderProps) {
  const caption =
    stage === "resolving"
      ? "Finding the best available stream"
      : "Starting your video…";
  const displayTitle = title?.trim();

  return (
    <div
      className={cn("xora-cinema-loader", className)}
      data-stage={stage}
      data-variant={variant}
      role="status"
      aria-live="polite"
      aria-label={
        stage === "resolving"
          ? "Finding the best available stream"
          : "Starting your video"
      }
    >
      <div className="xora-cinema-loader-emblem" aria-hidden="true">
        <span>x</span>
      </div>
      <div className="xora-cinema-loader-wordmark">
        XORA <span>CINEMA</span>
      </div>
      {displayTitle ? (
        <p className="xora-cinema-loader-title">
          {stage === "resolving" ? "Preparing" : "Starting"} {displayTitle}
        </p>
      ) : null}
      <div className="xora-cinema-loader-track" aria-hidden="true">
        <span />
      </div>
      <p className="xora-cinema-loader-caption">{caption}</p>
    </div>
  );
}
