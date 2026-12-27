import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { AcousticLab } from "./acoustics/AcousticLab";

createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <AcousticLab />
  </StrictMode>
);
