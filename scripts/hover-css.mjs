// A finger leaves :hover behind: the browser keeps it on the last thing touched, so a
// closed menu's button stays lit. Every authored :hover rule therefore only applies
// where the pointer can hover; what else the same rule styles (focus, pressed, active)
// keeps applying everywhere.
const listed = /(:is\([^()]*):hover\s*,\s*|(:is\([^()]*?)\s*,\s*:hover/g;

export function hoverForMice() {
  const inMedia = (node) => node && (node.type === "atrule" && /hover:\s*hover/.test(node.params) || inMedia(node.parent));
  return {
    postcssPlugin: "hover-for-mice",
    Once(root, { AtRule }) {
      root.walkRules(/:hover/, (rule) => {
        if (inMedia(rule.parent)) return;
        const always = [], hovered = [];
        for (const selector of rule.selectors) {
          const rest = selector.replace(listed, "$1$2").replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "");
          const plain = !rest.includes(":hover");
          if (selector.replace(/:not\([^()]*(?:\([^()]*\)[^()]*)*\)/g, "").includes(":hover")) hovered.push(selector);
          if (plain) always.push(selector.replace(listed, "$1$2"));
        }
        if (!hovered.length) return;
        rule.after(new AtRule({ name: "media", params: "(hover: hover)", nodes: [rule.clone({ selectors: hovered })] }));
        if (always.length) rule.selectors = always;
        else rule.remove();
      });
    },
  };
}
