// Small DOM helpers shared by the filter panels.
let counter = 0;

export function uid(prefix = "dt") {
  counter += 1;
  return `${prefix}-${counter}`;
}

export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([name, value]) => {
    if (value === undefined || value === null || value === false) return;
    if (name === "className") node.className = value;
    else if (name === "text") node.textContent = value;
    else if (name in node && typeof value !== "string") node[name] = value;
    else node.setAttribute(name, value === true ? "" : value);
  });
  node.append(...[].concat(children).filter(Boolean));
  return node;
}

// A labelled control: <label for> + control, stacked.
export function field(labelText, control) {
  control.id ||= uid("dt-field");
  return el("div", { className: "dt-field" }, [
    el("label", { className: "dt-field__label", for: control.id, text: labelText }),
    control,
  ]);
}

// Text-like inputs report on a short delay so typing doesn't re-filter on every key.
export function debounce(fn, ms = 200) {
  let timer = null;
  const debounced = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  debounced.flush = (...args) => {
    clearTimeout(timer);
    fn(...args);
  };
  return debounced;
}
