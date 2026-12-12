import { test, expect } from "vitest";
import { gameLinks } from "../web/js/public-links.js";

test("series links and room invitations use only the official origins", () => {
  const old = "https://chameleonjp-lab.github.io";
  const next = "https://chameleonjp.com";
  for (const origin of [old, next, next + ".example", next + ":443", "http://localhost:5173"]) {
    const site = origin === next ? next : old;
    const links = gameLinks(origin);
    expect(links).toEqual({
      publicUrl: site + "/songen_wo_kakeyouka3/",
      rankingUrl: site + "/chameleonjp_lab/ranking.html?game=songen_wo_kakeyouka3_online",
      practice: site + "/songen_wo_kakeyouka/",
      series: site + "/songen_wo_kakeyouka2/",
    });
    const invite = new URL(links.publicUrl);
    invite.hash = "room=1234";
    expect(invite.href).toBe(site + "/songen_wo_kakeyouka3/#room=1234");
  }
});
