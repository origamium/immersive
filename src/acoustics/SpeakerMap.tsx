import { subBehindSeat } from "./analysis";
import { speakerName } from "./defaults";
import type { RoomModel } from "./types";

/** Seen from above, in percent. Height loudspeakers sit inside the floor ones so that every one can be touched. */
const places: Record<string, [left: number, top: number]> = {
  FL: [22, 17],
  FR: [78, 17],
  C: [50, 14],
  LFE: [9, 34],
  SL: [10, 57],
  SR: [90, 57],
  SBL: [22, 88],
  SBR: [78, 88],
  TFL: [36, 34],
  TFR: [64, 34],
  TML: [30, 56],
  TMR: [70, 56],
  TRL: [36, 73],
  TRR: [64, 73],
};

export function SpeakerMap({
  room,
  chosen,
  active,
  done = [],
  available = () => true,
  disabled,
  onPick,
}: {
  room: RoomModel;
  chosen: string[];
  /** Sounding right now. */
  active?: string;
  done?: string[];
  available?(speaker: string): boolean;
  disabled?: boolean;
  onPick(speaker: string): void;
}) {
  return (
    <fieldset className="map" aria-label="スピーカー" disabled={disabled}>
      <i className="screen" />
      <span className="seat" role="img" aria-label="席" />
      {room.speakers.map(({ id, label }) => {
        const [left, top] =
          id === "LFE" && subBehindSeat(room)
            ? [50, 71]
            : (places[id] ?? [50, 50]);
        return (
          <button
            type="button"
            key={id}
            className={id.startsWith("T") ? "height" : undefined}
            style={{ left: `${left}%`, top: `${top}%` }}
            disabled={!available(id)}
            aria-label={`${speakerName(id)} ${label}`}
            aria-pressed={chosen.includes(id)}
            aria-current={active === id || undefined}
            data-done={done.includes(id) || undefined}
            data-unavailable={!available(id) || undefined}
            onClick={() => onPick(id)}
          >
            {speakerName(id)}
          </button>
        );
      })}
    </fieldset>
  );
}
