// Do not forward room, language or preview URL parameters to shared links.
export function gameLinks(origin = globalThis.location?.origin) {
  const site = origin === "https://chameleonjp.com" ? origin : "https://chameleonjp-lab.github.io";
  return {
    publicUrl: site + "/songen_wo_kakeyouka3/",
    rankingUrl: site + "/chameleonjp_lab/ranking.html?game=songen_wo_kakeyouka3_online",
    practice: site + "/songen_wo_kakeyouka/",
    series: site + "/songen_wo_kakeyouka2/",
  };
}
