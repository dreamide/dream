import { describeGoal, isGoalRunning } from "./codex-commands.js";

/** How long a goal's turn waits for Codex to start the goal's next one. */
const GOAL_NEXT_TURN_WAIT_MS = 5000;

export function createGoalFollower(turn, life) {
  // An Agent command's goal: Codex runs turns for it until it stops being
  // active, and this Agent turn follows all of them (codex-commands.js).
  let goalMode = false;
  let goal = null;
  let rootTurnRunning = false;
  let goalWaitTimer = null;
  let noteCount = 0;
  life.defer(() => clearTimeout(goalWaitTimer));

  const writeNote = (text) => {
    noteCount += 1;
    const id = `codex-command-${noteCount}`;
    turn.text(text, id);
    turn.endText(id, "text");
  };

  const endGoalTurn = () => {
    clearTimeout(goalWaitTimer);
    if (life.ended) return;
    writeNote(describeGoal(goal));
    life.done();
  };

  // After a goal's turn: Codex starts the next one itself while the goal
  // is active, within moments; a goal that stays active with no turn
  // (after an interruption) ends this Agent turn too.
  const settleGoalTurn = () => {
    if (goal && isGoalRunning(goal.status)) {
      clearTimeout(goalWaitTimer);
      goalWaitTimer = setTimeout(endGoalTurn, GOAL_NEXT_TURN_WAIT_MS);
      return;
    }
    endGoalTurn();
  };

  return {
    writeNote,
    get active() {
      return goalMode;
    },
    get running() {
      return rootTurnRunning;
    },
    start(value) {
      goalMode = true;
      goal = value;
      if (!rootTurnRunning) settleGoalTurn();
    },
    update(value) {
      goal = value;
      if (goalMode && !rootTurnRunning && !isGoalRunning(goal.status)) {
        endGoalTurn();
      }
    },
    paused(value) {
      goal = value ?? goal;
    },
    finish: endGoalTurn,
    turnStarted() {
      rootTurnRunning = true;
      clearTimeout(goalWaitTimer);
    },
    turnCompleted() {
      rootTurnRunning = false;
    },
    settle() {
      if (goalMode) settleGoalTurn();
      else life.done();
    },
  };
}
