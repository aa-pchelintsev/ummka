// Treat fractional scroll offsets and rounding within one CSS pixel as the top.
export function atListStart(scrollTop: number) {
  return scrollTop <= 1;
}

export function firstVisibleRowIndex(rows: ArrayLike<Element>, top: number) {
  let first = 0;
  let end = rows.length;
  while (first < end) {
    const middle = first + Math.floor((end - first) / 2);
    if (rows[middle].getBoundingClientRect().bottom <= top) first = middle + 1;
    else end = middle;
  }
  return first;
}
