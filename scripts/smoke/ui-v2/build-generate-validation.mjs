export async function checkGenerateValidation(page, check) {
  const name = "Generate moves from this position";
  async function open() {
    await page.waitForFunction(title => ![...document.querySelectorAll("dialog:not([open])")]
      .some(el => el.querySelector(".modal-title")?.textContent.trim() === title), name);
    await page.locator("#build-menu").click();
    await page.locator('#repertoire-context-menu [data-action="explore"]').click();
    await page.locator('#repertoire-context-menu [data-action="build-generate"]').click();
    return page.getByRole("dialog", { name, exact: true });
  }

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.keyboard.press("Home");
    let dialog = await open();
    check(await dialog.getByRole("radio", { name: "Standard 340" }).isChecked(), `${width}: opponent-turn Standard should be 340`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowRight");
    dialog = await open();
    const standard = dialog.getByRole("radio", { name: "Standard 190" });
    const focused = dialog.getByRole("radio", { name: "Focused 40" });
    check(await standard.isChecked(), `${width}: own-turn Standard should be 190`);
    check(await dialog.locator('input[type="number"], input[type="range"]').count() === 0, `${width}: no editable numeric controls`);
    await standard.press("ArrowLeft");
    check(await focused.isChecked(), `${width}: keyboard should select the preceding size`);
    await dialog.locator("summary").click();
    const output = dialog.locator("output");
    await dialog.getByRole("button", { name: "Max 2,000" }).click();
    check(await output.textContent() === "2,000", `${width}: maximum should be reachable`);
    await dialog.getByRole("button", { name: "Subtract 100 moves" }).click();
    await dialog.getByRole("button", { name: "Add 2 moves" }).click();
    check(await output.textContent() === "1,902", `${width}: coarse and fine adjustment should compose`);
    await dialog.getByRole("button", { name: "Min 2" }).click();
    await dialog.getByRole("button", { name: "Subtract 2 moves" }).click();
    check(await output.textContent() === "2", `${width}: selection should clamp at the minimum`);
    await dialog.locator("summary").click();
    check(await dialog.locator("summary").getByText("2").isVisible(), `${width}: collapsed Fine-tune should show the custom amount`);
    if (width === 1440) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    else await dialog.getByRole("button", { name: "Generate", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
  }
}
