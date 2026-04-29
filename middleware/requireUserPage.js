/**
 * For HTML routes: send guests to Login instead of returning JSON 401.
 * Optional ?next= preserves where the user wanted to go after login.
 */
function requireUserPage(req, res, next) {
  if (!req.session.user) {
    const nextUrl = encodeURIComponent(req.originalUrl || "/dashboard");
    return res.redirect(`/login?next=${nextUrl}`);
  }
  next();
}

module.exports = requireUserPage;
