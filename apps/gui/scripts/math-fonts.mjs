import { readFile } from "node:fs/promises";

// All supported WebViews use WOFF2. Keep the upstream layout CSS and its matching
// fonts together without shipping a second and third copy of every face.
export const mathFonts = {
  name: "katex-woff2",
  setup(build) {
    build.onLoad({ filter: /[/\\]katex[/\\]dist[/\\]katex-swap\.min\.css$/ }, async ({ path }) => {
      const original = await readFile(path, "utf8");
      const contents = original.replace(
        /,url\(fonts\/KaTeX_[^)]+\.(?:woff|ttf)\) format\("(?:woff|truetype)"\)/g,
        "",
      );
      return { contents, loader: "css" };
    });
  },
};
