import { isSM58 } from "./microphones";
import type { MeasurementContext } from "./types";

export function MicrophoneNotice({ context }: { context: MeasurementContext }) {
  if (!isSM58(context)) return null;
  return (
    <aside className="note microphone-note" aria-label="SM58の測定範囲">
      <strong>SHURE SM58 · 参考測定</strong>
      <p>50 Hz未満・15 kHz超は仕様範囲外。向きとゲインを固定して比較。</p>
      <p>UR12のMIC入力1に接続。48V、Direct Monitor、LoopbackはOFF。</p>
      <a
        href="https://pubs.shure.com/view/guide/SM58/en-US.pdf"
        target="_blank"
        rel="noreferrer"
      >
        Shure公式仕様
      </a>
      {" · "}
      <a
        href="https://download.steinberg.net/downloads_hardware/UR12/UR12_documentation/Manual/ur12_en_om_a0.pdf"
        target="_blank"
        rel="noreferrer"
      >
        UR12接続ガイド
      </a>
    </aside>
  );
}
