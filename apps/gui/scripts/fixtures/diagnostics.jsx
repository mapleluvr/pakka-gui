import { createRoot } from "react-dom/client";
import { usePakkaConnection } from "../../src/features/identity/usePakkaConnection.js";
import { useIdentityControls } from "../../src/features/identity/IdentityControls.js";
import { LocalDiagnostics } from "../../src/features/fleet/LocalDiagnostics.js";
import "../../src/app/style.css";
import "../../src/app/palettes.css";
import "../../src/host/surfaces.css";
const sample = (window.audit = {
  exchange: 0,
  hello: 0,
  btn: (s) => [...document.querySelectorAll("button")].find((b) => b.innerText.trim() === s),
});
const original = window.fetch.bind(window);
window.fetch = async (url, options) => {
  if (typeof url !== "string" || !url.startsWith(location.origin + "/pakka-webui/"))
    return original(url, options);
  if (url.endsWith("/exchange")) {
    sample.exchange++;
    return new Response("", { status: 200 });
  }
  sample.hello++;
  return new Response("sensitive transport text", { status: 502 });
};
function Page() {
  const identity = usePakkaConnection();
  const { dialog } = useIdentityControls({
    ...identity,
    initialCredential: { kind: "invite", token: "synthetic-sample" },
  });
  return (
    <>
      <LocalDiagnostics />
      {dialog}
    </>
  );
}
createRoot(document.getElementById("root")).render(<Page />);
