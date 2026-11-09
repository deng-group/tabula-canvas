import { createRoot } from "react-dom/client";
import { App } from "./App";
import { Home } from "./Home";
import { TOKEN } from "./model";
import "./styles.css";

createRoot(document.getElementById("root")!).render(TOKEN ? <App /> : <Home />);
