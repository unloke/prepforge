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
    check(await dialog.getByRole("slider", { name: "Coverage over 2 moves" }).inputValue() === "70", `${width}: opponent-turn default should be 70`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowRight");
    dialog = await open();
    const slider = dialog.getByRole("slider", { name: "Coverage over 2 moves" });
    const output = dialog.locator("output");
    check(await slider.inputValue() === "70" && await output.textContent() === "70%", `${width}: own-turn default should be 70`);
    check(await dialog.locator('input[type="number"], details').count() === 0, `${width}: slider should be directly available`);

    const { x, y, width: trackWidth, height } = await slider.boundingBox();
    await page.mouse.move(x + trackWidth * 0.25, y + height / 2);
    await page.mouse.down();
    const start = Number(await slider.inputValue());
    await page.mouse.move(x + trackWidth * 0.75, y + height / 2, { steps: 8 });
    const dragged = Number(await slider.inputValue());
    check(dragged > start && dragged < 100, `${width}: dragging should adjust the slider before release`);
    check(await output.textContent() === `${dragged}%`, `${width}: dragging should update the readout`);
    await page.mouse.up();

    await slider.press("End");
    check(await output.textContent() === "100%", `${width}: maximum should be reachable`);
    await slider.press("Home");
    check(await output.textContent() === "5%", `${width}: minimum should be reachable`);
    await slider.press("ArrowRight");
    check(await output.textContent() === "10%", `${width}: arrow keys should adjust by 5`);
    if (width === 1440) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    else await dialog.getByRole("button", { name: "Generate", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
  }
}
