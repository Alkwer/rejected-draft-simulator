// Native file inputs show the browser's language. These pickers keep the English UI and name the chosen files.
export function bindFilePickers(root = document) {
  for (const input of root.querySelectorAll(".file-picker input[type=file]")) {
    const label = input.closest(".file-picker").querySelector("[data-file-empty]");
    if (!label) continue;
    const update = () => {
      const files = Array.from(input.files ?? []);
      label.textContent = files.length === 0 ? label.dataset.fileEmpty
        : files.length === 1 ? files[0].name : `${files.length} files`;
    };
    input.addEventListener("change", update);
    input.form?.addEventListener("reset", () => setTimeout(update));
    update();
  }
}

bindFilePickers();
