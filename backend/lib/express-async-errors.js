// Express 4 ignores promises returned by route handlers, so a rejected async
// handler becomes an unhandledRejection and kills the Node process. This patch
// forwards those rejections to next(err) so the app's error middleware answers
// with a 500 instead. Import it before any routes are registered.
import Layer from "express/lib/router/layer.js";

const originalHandle = Layer.prototype.handle_request;

Layer.prototype.handle_request = function handleRequest(req, res, next) {
  const fn = this.handle;
  // Error middleware (arity 4) is called through handle_error, not here.
  if (fn.length > 3) return next();
  try {
    const result = fn(req, res, next);
    if (result && typeof result.then === "function") {
      result.then(undefined, (err) => next(err ?? new Error("Rejected with no reason")));
    }
  } catch (err) {
    next(err);
  }
};

Layer.prototype.handle_request.original = originalHandle;
