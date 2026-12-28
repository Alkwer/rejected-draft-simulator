// The dashboard shows one job at a time. Each view keeps its own details and form state while hidden.
let buttons = [];
let views = [];

/** @param {{ onChange?: (name: string) => void }} [options] */
export function initViews({ onChange } = {}) {
  buttons = [...document.querySelectorAll("[data-show-view]")];
  views = [...document.querySelectorAll("[data-view]")];
  for (const button of buttons) {
    button.addEventListener("click", () => {
      const name = button.dataset.showView;
      showView(name);
      // A view made of collapsed sections opens its main one, so a tab never lands on a bare list of headings.
      const view = views.find((item) => item.dataset.view === name);
      const main = view?.dataset.opens && view.querySelector(view.dataset.opens);
      if (main && !view.querySelector(":scope > details[open]")) main.open = true;
      window.scrollTo(0, 0);
      onChange?.(name);
    });
  }
}

export function showView(name) {
  if (!views.some((view) => view.dataset.view === name)) return;
  for (const view of views) view.hidden = view.dataset.view !== name;
  for (const button of buttons) {
    if (button.dataset.showView === name) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  }
}

/** Shows the view around an element before code scrolls to it or moves focus there. */
export function revealView(element) {
  const view = element?.closest?.("[data-view]");
  if (view?.hidden) showView(view.dataset.view);
}
