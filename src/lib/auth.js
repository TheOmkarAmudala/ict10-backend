'use strict';
const jwt = require('jsonwebtoken');
const config = require('../config');
const { col } = require('../db');
const { unauthorized, forbidden } = require('./errors');

const ROLES = [
  'fan', 'player', 'franchise_owner', 'team_manager', 'brand', 'umpire', 'scorer',
  'media', 'medical', 'finance', 'admin', 'super_admin',
];
const STAFF_ROLES = ['admin', 'super_admin'];

function signToken(user) {
  return jwt.sign({ sub: user._id, roles: user.roles, tv: user.tokenVersion || 0 }, config.jwtSecret, { expiresIn: config.jwtExpiresIn });
}

async function loadUser(req) {
  const h = req.headers.authorization || '';
  const m = h.match(/^Bearer (.+)$/);
  if (!m) return null;
  let payload;
  try {
    payload = jwt.verify(m[1], config.jwtSecret);
  } catch (e) {
    throw unauthorized('Invalid or expired token');
  }
  const user = await col('users').findOne({ _id: payload.sub });
  if (!user) throw unauthorized('Account not found');
  if (user.status === 'suspended') throw forbidden('Account suspended');
  if ((payload.tv || 0) !== (user.tokenVersion || 0)) throw unauthorized('Session revoked');
  return user;
}

async function authenticate(req, res, next) {
  try {
    const user = await loadUser(req);
    if (!user) throw unauthorized();
    req.user = user;
    next();
  } catch (e) { next(e); }
}

async function optionalAuth(req, res, next) {
  try {
    req.user = await loadUser(req);
    next();
  } catch (e) { next(e); }
}

const hasRole = (user, ...roles) => !!user && (user.roles.includes('super_admin') || roles.some((r) => user.roles.includes(r)));
const isAdmin = (user) => hasRole(user, 'admin');

function requireRoles(...roles) {
  return (req, res, next) => (hasRole(req.user, ...roles) ? next() : next(forbidden()));
}

function canAccessFranchise(user, franchiseId) {
  return isAdmin(user) || (user && (user.franchiseIds || []).includes(franchiseId));
}

function assertFranchiseAccess(user, franchiseId) {
  if (!canAccessFranchise(user, franchiseId)) throw forbidden('This franchise is outside your access');
}

function canAccessBrand(user, brandId) {
  return isAdmin(user) || (user && (user.brandIds || []).includes(brandId));
}

function assertBrandAccess(user, brandId) {
  if (!canAccessBrand(user, brandId)) throw forbidden('This brand is outside your access');
}

function publicUser(u) {
  if (!u) return u;
  const { passwordHash, otp, ...rest } = u; // eslint-disable-line no-unused-vars
  return rest;
}

module.exports = {
  ROLES, STAFF_ROLES, signToken, authenticate, optionalAuth, requireRoles, hasRole, isAdmin,
  canAccessFranchise, assertFranchiseAccess, canAccessBrand, assertBrandAccess, publicUser,
};
