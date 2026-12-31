// The automatic-rename plugin decorates the first nine workspaces, and the first nine
// tabs of each, with the key that switches to them: "Face 1" is reported as "[1] Face 1".
// That key is the item's POSITION in its list, and `number` is not — Herdr never reuses a
// number, so after one tab closes the third tab is "[3] Face 3" with `number: 4`. Matching
// on the number alone lost every Face tab past the gap, and the next start made new ones.
//
// The prefix is a keyboard hint, not the name anybody gave the thing. Strip it only when
// it is this item's own key, so a tab a human really did call "[3] notes" keeps its name.
export function plainLabel(item, position) {
  const label = item?.label ?? '';
  for (const key of [position, item?.number]) {
    const prefix = `[${key}] `;
    if (label.startsWith(prefix)) return label.slice(prefix.length);
  }
  return label;
}

// Asked for in place of a tab id: an ordinary shell that never touches Herdr. No tab can
// be mistaken for it, since Herdr's ids all carry a colon.
export const PLAIN_SHELL = 'shell';
