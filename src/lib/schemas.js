'use strict';
const Joi = require('joi');

const id = Joi.string().max(64).pattern(/^[A-Za-z0-9_-]+$/);
const mobile = Joi.string().pattern(/^\+91[6-9]\d{9}$/).message('mobile must be an Indian number in +91XXXXXXXXXX format');
const pincode = Joi.string().pattern(/^[1-9]\d{5}$/);
const paging = { page: Joi.number().integer().min(1), limit: Joi.number().integer().min(1).max(100) };
const idParam = Joi.object({ id: id.required() });
const paise = Joi.number().integer().min(0);
const address = Joi.object({
  line1: Joi.string().max(200).required(), line2: Joi.string().max(200).allow(''), city: Joi.string().max(100).required(),
  district: Joi.string().max(100), state: Joi.string().max(100).required(), pincode: pincode.required(),
});

module.exports = { id, mobile, pincode, paging, idParam, paise, address };
