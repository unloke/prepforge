// Linked accounts also start the game watcher outside the Games view.
export async function routeLichessAccount(target, games = () => "") {
  await routeLichessGames(target, games);
  await target.route("https://lichess.org/api/users/status**", route => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: [],
  }));
  return target.route("https://lichess.org/api/user/**", (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: { id: "me_user", username: "me_user", perfs: {} },
  }));
}

// The browser reads opening statistics straight from Lichess's explorer with a
// token PrepForge hands it. `respond(url)` answers for the explorer; the smokes
// never touch the network for it.
export async function routeLichessExplorer(target, respond) {
  await target.route("**/api/lichess/explorer-token", (route) => route.fulfill({ json: { token: "smoke" } }));
  await target.route("https://explorer.lichess.ovh/**", async (route) => route.fulfill({
    headers: { "access-control-allow-origin": "*" },
    json: await respond(new URL(route.request().url())),
  }));
}

// The public game export, read by the browser: `respond(url)` returns the PGN or
// NDJSON text (or { status } for a failure).
function routeLichessGames(target, respond) {
  return target.route("https://lichess.org/api/games/user/**", async (route) => {
    const answer = await respond(new URL(route.request().url()));
    const failed = typeof answer !== "string";
    return route.fulfill({
      status: failed ? answer.status : 200,
      headers: { "access-control-allow-origin": "*" },
      contentType: "text/plain",
      body: failed ? "" : answer,
    });
  });
}
