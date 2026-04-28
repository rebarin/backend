export function authorize(allowedRoles = []) {
  return (req, res, next) => {
    if (!req.user || !req.user.role) {
      return res.status(401).json({
        message: "Unauthorized"
      });
    }

    // 🔥 NORMALISASI ROLE BACKEND
    const userRole = req.user.role.toLowerCase();
    const roles = allowedRoles.map(r => r.toLowerCase());

    if (!roles.includes(userRole)) {
      return res.status(401).json({
        message: "Unauthorized"
      });
    }

    next();
  };
}
