// Shared look of the CVD window's drawings: bigger in stream mode, so viewers on a phone can read it.
export const ui = { scale: 1 };
export const font = (px: number, weight = 600) => `${weight} ${Math.round(px * ui.scale)}px Onest, Inter, system-ui, sans-serif`;
