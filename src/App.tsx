import { lazy, Suspense } from "react";

const AcousticLab = lazy(() =>
  import("./acoustics/AcousticLab").then((module) => ({
    default: module.AcousticLab,
  }))
);
const SpeakerLayoutApp = lazy(() =>
  import("./visualizer/SpeakerLayoutApp").then((module) => ({
    default: module.SpeakerLayoutApp,
  }))
);

const layoutView =
  window.location.pathname.replace(/\/$/, "") === "/visualizer";

export function App() {
  return (
    <Suspense>
      {layoutView ? (
        <>
          <a className="back" href="/">
            音響測定に戻る
          </a>
          <SpeakerLayoutApp />
        </>
      ) : (
        <AcousticLab />
      )}
    </Suspense>
  );
}
