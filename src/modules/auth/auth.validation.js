import Joi from "joi";

export const loginSchema = Joi.object({
  identity: Joi.string().required(),
  password: Joi.string().required(),

  // 🔥 CAPTCHA BOLEH KOSONG / TIDAK DIKIRIM
  captcha: Joi.string().allow("").optional()
});
