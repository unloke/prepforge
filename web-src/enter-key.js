// The Enter that submits. While an input method is composing (Chinese, Japanese,
// Korean), Enter picks the characters: isComposing says so, except in Safari, which
// ends the composition first and reports the key as 229.
export const isSubmitEnter = (event) => event.key === "Enter" && !event.isComposing && event.keyCode !== 229;
