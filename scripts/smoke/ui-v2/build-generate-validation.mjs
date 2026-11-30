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
    let limit = dialog.getByRole("spinbutton", { name: /Maximum new moves/ });
    check(await limit.inputValue() === "340", `${width}: opponent-turn default should be 340`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await page.locator('#builder-tree .mtree-move[data-node-id="n1"]').click();
    dialog = await open();
    limit = dialog.getByRole("spinbutton", { name: /Maximum new moves/ });
    check(await dialog.locator("[data-field]").count() === 1, `${width}: Generate has one input`);
    check(await limit.inputValue() === "190", `${width}: own-turn default should be 190`);
    for (const value of ["", "0", "3", "2002"]) {
      await limit.fill(value);
      await limit.press("Enter");
      const error = dialog.getByRole("alert");
      await error.waitFor();
      check((await error.textContent()).includes("2 to 2,000"), `${width}: invalid limit ${value} should show an error`);
    }
    await limit.fill("2000");
    check(await limit.evaluate(input => input.validity.valid), `${width}: 2,000 should be accepted`);
    if (width === 1440) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    else {
      await limit.fill("2");
      await limit.press("Enter");
    }
    await dialog.waitFor({ state: "hidden" });
  }
}
