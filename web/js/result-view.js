import { gameLinks } from "./public-links.js";
import { $, displayName, fighterAppearance } from "./view.js";
import { language, t } from "./i18n.js";
import { opponentLabel, prepareResultImage } from "./result-image.js";

const outcomes = { win: "m036", loss: "m112", draw: "m113", interrupted: "interrupted" };

export function outcomeText(result, seat) {
  return t(outcomes[result.outcomeBySeat[seat]] ?? "interrupted");
}

const limbs = ["leftArm", "rightArm", "leftFoot", "rightFoot"];

export function dignityResult(result, seat) {
  const outcome = result.outcomeBySeat[seat];
  if (outcome !== "win" && outcome !== "loss") return null;
  const losingSeat = outcome === "win" ? 1 - seat : seat;
  const parts = result.finalSnapshot?.players?.[losingSeat]?.parts;
  return {
    outcome,
    brokenLimbs: limbs.filter(part => parts?.[part]?.broken).length,
    headBroken: Boolean(parts?.head?.broken),
  };
}

export function dignityText(result, seat) {
  const details = dignityResult(result, seat);
  if (!details) return "";
  const opponentSeat = 1 - seat;
  const won = details.outcome === "win";
  const intensity = details.brokenLimbs ? t(`dignityLevel${details.brokenLimbs}`) : "";
  const text = t(won ? "dignityWin" : "dignityLoss", {
    p0: displayName(result.players?.[opponentSeat], opponentSeat), p1: intensity,
  });
  return text + (details.headBroken ? (won ? "💪" : "💩💦") : "");
}

export function reasonText(result, seat) {
  if (result.reason === "interrupted") return "";
  if (result.reason === "points") {
    return [t("points"), dignityText(result, seat)].filter(Boolean).join(" ");
  }
  return dignityText(result, seat) || t(result.reason === "forfeit" ? "forfeitReason" : result.reason);
}

export function formatScore(score) {
  return Number.isFinite(score) ? new Intl.NumberFormat(language).format(score) : "—";
}

export function showAnnouncement(result, seat, board) {
  $("#announcement-outcome").textContent = outcomeText(result, seat);
  const reason = reasonText(result, seat);
  $("#announcement-reason").textContent = reason;
  $("#announcement-reason").hidden = !reason;
  board.render(result.finalSnapshot);
}

export function breakdownRows(result, seat) {
  const stats = result.statsBySeat[seat];
  const won = result.outcomeBySeat[seat] === "win";
  return [
    ["winBonus", Number(won), 5000],
    ["m042", stats.attacks, -30],
    ["m043", stats.guardSuccess, 120],
    ["m044", Math.max(0, stats.enemyPartsBroken - stats.enemyHeadBroken), 300],
    ["headBreak", stats.enemyHeadBroken, 1000],
    ["brokenPartHits", stats.enemyBrokenPartHits, 300],
    ["m045", stats.playerPartsBroken, -500],
    ["hitsOnOwnBrokenParts", stats.playerBrokenPartHits, -300],
    ["m046", stats.elapsedSec, -10]
  ];
}

export function shareSnapshot(result, seat) {
  const snapshot = result.finalSnapshot;
  const finalPlayers = snapshot && (!snapshot.matchId || snapshot.matchId === result.matchId)
    ? snapshot.players ?? [] : [];
  const players = [seat, 1 - seat].map((s, i) => ({
    role: i === 0 ? t("you") : opponentLabel(),
    identity: displayName(result.players?.[s], s),
    score: formatScore(result.scoreBySeat[s]),
    appearance: fighterAppearance(finalPlayers[s], finalPlayers[1 - s]),
  }));
  const rows = Number.isFinite(result.scoreBySeat[seat]) && result.statsBySeat?.[seat] ? breakdownRows(result, seat) : [];
  const url = gameLinks().publicUrl;
  const outcome = outcomeText(result, seat), reason = reasonText(result, seat), title = t("title");
  const caption = dignityText(result, seat);
  const textWithUrl = t("scoreText", {p0:title,p1:outcome,p2:players[0].score,p3:url,p4:caption?caption+"\n":""});
  const text = textWithUrl.replace(url, "").trim();
  const intent = new URL("https://twitter.com/intent/tweet");
  intent.searchParams.set("text",textWithUrl);
  return {players,title,outcome,reason,breakdownLabel:t("scoreTitle"),url,text,intent:intent.href,breakdown:rows.map(([key,count,weight])=>[t(key),`${formatScore(count)} × ${formatScore(weight)}`])};
}

export function showScore(result, seat, canReturn, rankingsPublic) {
  $("#score-outcome").textContent = outcomeText(result, seat);
  const reason = reasonText(result, seat);
  $("#score-reason").textContent = reason;
  $("#score-reason").hidden = !reason;
  $("#score-value").textContent = formatScore(result.scoreBySeat[seat]);
  $("#return-to-room").hidden = !canReturn;
  const breakdown = $("#score-breakdown");
  breakdown.replaceChildren();
  const haveScore = Number.isFinite(result.scoreBySeat[seat]) && Boolean(result.statsBySeat?.[seat]);
  breakdown.hidden = !haveScore;
  if (haveScore) {
    for (const [key, count, weight] of breakdownRows(result, seat)) {
      const row = document.createElement("div");
      const label = document.createElement("dt");
      const calculation = document.createElement("dd");
      label.textContent = t(key);
      calculation.textContent = `${formatScore(count)} × ${formatScore(weight)}`;
      row.append(label, calculation);
      breakdown.append(row);
    }
  }
  const data = shareSnapshot(result, seat);
  const participants = $("#score-participants");
  participants.replaceChildren(...data.players.map(player => {
    const item = document.createElement("div"), role = document.createElement("span"), details = document.createElement("strong");
    role.textContent = player.role;
    details.textContent = `${player.identity} · ${player.score}`;
    item.append(role,details);
    return item;
  }));
  prepareResultImage(data);
  const rankingStatus = $("#ranking-status");
  rankingStatus.hidden = !rankingsPublic || result.rankingStatus !== "pending";
  rankingStatus.textContent = rankingStatus.hidden ? "" : t("rankingPending");
}
