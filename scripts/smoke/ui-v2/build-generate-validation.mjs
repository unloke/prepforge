export async function checkGenerateValidation(page, check) {
  const name = "Generate moves from this position";
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForFunction(title => ![...document.querySelectorAll("dialog:not([open])")]
      .some(el => el.querySelector(".modal-title")?.textContent.trim() === title), name);
    await page.locator("#build-menu").click();
    await page.locator('#repertoire-context-menu [data-action="explore"]').click();
    await page.locator('#repertoire-context-menu [data-action="build-generate"]').click();
    const dialog = page.getByRole("dialog", { name, exact: true });
    const slider = dialog.getByRole("slider", { name: "Preparation size", exact: true });
    const budget = dialog.locator('[data-note="budget"] b');
    await slider.waitFor();
    check(await dialog.locator("[data-field]").count() === 1, `${width}: Generate has one input`);
    check(await budget.textContent() === "Up to 12", `${width}: default budget should be 12`);
    for (const [key, size] of [["End", 32], ["Home", 4], ["ArrowRight", 6]]) {
      await slider.press(key);
      check(await budget.textContent() === `Up to ${size}`, `${width}: ${key} should update the shown budget`);
      check(await slider.getAttribute("aria-valuetext") === `Up to ${size} moves for your side`,
        `${width}: the accessible slider should report the matching budget`);
    }
    if (width === 1440) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    else await slider.press("Enter");
    await dialog.waitFor({ state: "hidden" });
  }
}
