export async function checkGenerateValidation(page, check) {
  const name = "Generate moves";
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
    const parts = () => ({ trunk: dialog.getByRole("slider", { name: "Main line" }), replies: dialog.getByRole("slider", { name: "Replies answered" }) });
    check(await parts().trunk.inputValue() === "10" && await parts().replies.inputValue() === "60", `${width}: default size`);
    await dialog.getByRole("button", { name: "Cancel", exact: true }).click();

    await dialog.waitFor({ state: "hidden" });
    await page.keyboard.press("ArrowRight");
    dialog = await open();
    const { trunk, replies } = parts();
    const [depth, share] = [dialog.locator("output").first(), dialog.locator("output").last()];
    check(await dialog.locator(".generate-tree .is-from").textContent({ timeout: 3000 }).catch(() => "nothing") === "e4", `${width}: the tree should grow from the selected move, got ${await dialog.locator(".generate-tree svg").textContent()}`);
    const { x, y, width: trackWidth, height } = await trunk.boundingBox();
    await page.mouse.move(x + trackWidth * 0.4, y + height / 2);
    await page.mouse.down();
    const start = Number(await trunk.inputValue());
    await page.mouse.move(x + trackWidth * 0.8, y + height / 2, { steps: 8 });
    const dragged = Number(await trunk.inputValue());
    check(dragged > start && dragged < 20, `${width}: pulling the trunk should lengthen it before release, got ${start} -> ${dragged}`);
    check(await depth.textContent() === `to move ${dragged}`, `${width}: the readout should name the last move, got ${await depth.textContent()}`);
    await page.mouse.up();
    const [end, picture] = [await dialog.locator(".tree-handle circle").last().boundingBox(), await trunk.boundingBox()];
    check(end.x > picture.x + picture.width * 0.4, `${width}: the handle should follow the pull`);

    await trunk.press("End");
    check(await trunk.inputValue() === "20", `${width}: the longest line should be reachable`);
    await trunk.press("Home");
    check(await trunk.inputValue() === "1", `${width}: a line is at least one move long, got ${await trunk.inputValue()}`);
    await replies.press("Home");
    check(await share.textContent() === "main line only", `${width}: no branches at zero`);
    await replies.press("ArrowRight");
    check(await share.textContent() === "10%", `${width}: arrow keys should adjust by 10`);
    if (width === 1440) await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
    else await dialog.getByRole("button", { name: "Generate", exact: true }).press("Enter");
    await dialog.waitFor({ state: "hidden" });
  }
}
