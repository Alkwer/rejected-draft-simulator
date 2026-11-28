const descriptions = {
  all_visible_sketches_have_low_odds: "Every visible opponent has a low estimated win chance.",
  no_remaining_visible_sketches: "There are no visible opponents left to fight.",
  requested_target_not_in_visible_run: "Your selected target is absent from the visible board.",
  target_present_and_favorable: "Your target is on the board and the forecast favors a win.",
  target_is_visible_and_favorable: "Your target is on the board and the forecast favors a win.",
  target_unavailable: "Your target is unavailable on this board.",
  target_win_rate_reached: "The target fight meets your win goal.",
  win_interval_crosses_fight_threshold: "More trials are needed to tell whether this fight meets the win goal.",
  best_visible_sketch_has_good_odds: "Another visible opponent offers a favorable fight.",
  best_visible_sketch_is_possible_but_risky: "The best available fight still carries a high risk of defeat.",
  visible_rewards_project_target_ready: "These rewards are projected to bring the target fight within reach.",
  visible_rewards_need_target_verification: "Some reward routes still need to be tested against your target.",
  no_projected_step_reaches_target: "The tested rewards improve your odds, but fall short of the win goal.",
  no_visible_progress_path: "The tested fights on this board offer no route to your win goal.",
  softcap_time_missing: "Enter the time to the softcap to compare waiting with another run.",
  softcap_time_elapsed: "The run has reached its softcap.",
  softcap_is_close: "The softcap is within your chosen waiting time.",
  current_run_ev_beats_waiting: "Fighting on this board offers more expected value than waiting.",
  softcap_is_far_and_current_run_ev_is_low: "The softcap is still far away and this board offers little expected value.",
  wanted_masterpiece_visible_and_favorable: "A Masterpiece you want is on the board and meets your win goal.",
  wanted_masterpiece_visible_but_low_odds: "A Masterpiece you want is on the board, but its win chance is low.",
  strong_opus_farm_value: "An Opus on this board offers worthwhile farm rewards.",
  no_wanted_masterpiece_or_strong_farm_value: "This board offers neither a wanted Masterpiece nor a strong farm.",
  active_or_available_opus_rewards_are_worth_farming: "A visible Opus offers worthwhile rewards.",
  no_high_odds_or_high_value_visible_sketch: "The visible fights offer low odds or little reward.",
  opus_farm_fight_time_censored: "Some Opus fights reached the time limit, so their farming rate is uncertain.",
  opus_farm_return_uncertain: "More trials are needed to estimate the return from farming this Opus.",
};

export function describeDecisionReason(reason) {
  if (!reason) return "";
  return Object.hasOwn(descriptions, reason) ? descriptions[reason] : String(reason).replaceAll("_", " ");
}
