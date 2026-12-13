// A COUNTDOWN THAT TELLS THE TRUTH
//
// A naive countdown subtracts 1 every second. Browsers slow timers in
// background tabs, so after a few minutes it would be badly wrong, and a
// person could think they still hold seats they have lost.
//
// This one stores the DEADLINE and, every tick, works out how long is really
// left from the clock. A late tick never makes it wrong.
//
// The clock and timers are passed in, so a test can control time.

export function startCountdown({
  deadlineMs,
  onTick,
  onExpire,
  now = () => Date.now(),
  schedule = (fn, ms) => setInterval(fn, ms),
  cancel = (id) => clearInterval(id),
  intervalMs = 1000,
}) {
  let timer = null;
  let finished = false;

  const secondsLeft = () => Math.max(0, Math.ceil((deadlineMs - now()) / 1000));

  function stop() {
    if (timer !== null) cancel(timer);
    timer = null;
    finished = true;
  }

  function tick() {
    if (finished) return;
    const left = secondsLeft();
    onTick(left);
    if (left === 0) {
      stop();
      onExpire(); // exactly once: `finished` is now true
    }
  }

  tick(); // show the first value straight away
  if (!finished) timer = schedule(tick, intervalMs);

  return { stop, secondsLeft, tick };
}