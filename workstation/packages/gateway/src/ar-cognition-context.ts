// @ts-nocheck
/**
 * What an agent is told about the body it has here: what it is, what it does by itself, and
 * the shell's own words. Its tools come with every message, so they are not repeated.
 */
export function buildArCognitionContextMarkdown(args) {
    const { shellSlug, shell, resolvedBehaviors, bindingSystemPrompt } = args;
    const lines = [];
    lines.push("### Your body here");
    lines.push(`- **Called**: ${shell.name} (\`${shellSlug}\`)`);
    if (shell.description?.trim()) {
        lines.push(`- **Description**: ${shell.description.trim()}`);
    }
    lines.push(`- **3D model**: \`${shell.model}\`${shell.scale != null ? ` · scale ${shell.scale}` : ""}`);
    const own = resolvedBehaviors.map((b) => b.description?.trim()).filter(Boolean);
    if (own.length) {
        lines.push("", "### What it does by itself");
        lines.push(...own.map((d) => `- ${d}`));
    }
    lines.push("");
    if (bindingSystemPrompt.trim()) {
        lines.push("### About having this body");
        lines.push(bindingSystemPrompt.trim());
    }
    return lines.join("\n");
}
