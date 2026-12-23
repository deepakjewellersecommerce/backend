require("dotenv").config();
const mongoose = require("mongoose");
require("./models/admin.model");
const Admin = mongoose.model("Admin");
const bcrypt = require("bcrypt");

const readEnv = () => {
  const email = (process.env.SUPER_ADMIN_EMAIL || "").trim();
  const password = process.env.SUPER_ADMIN_PASSWORD || "";
  const name = (process.env.SUPER_ADMIN_NAME || "").trim();

  const missing = Object.entries({
    SUPER_ADMIN_EMAIL: email,
    SUPER_ADMIN_PASSWORD: password,
    SUPER_ADMIN_NAME: name,
  })
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length) {
    throw new Error(`Missing required env var(s): ${missing.join(", ")}.`);
  }
  if (password.length < 8) {
    throw new Error("SUPER_ADMIN_PASSWORD must be at least 8 characters.");
  }
  if (!process.env.MONGO_URI) {
    throw new Error("Missing required env var(s): MONGO_URI.");
  }

  return { email, password, name };
};

const createAdmin = async () => {
  const { email, password, name } = readEnv();
  await mongoose.connect(process.env.MONGO_URI);

  if (await Admin.findOne({ email })) {
    throw new Error(
      "An admin with this email already exists and its password was not changed. Check that the account is yours."
    );
  }

  const hashedPassword = await bcrypt.hash(password, 10);
  await Admin.create({ name, email, password: hashedPassword });
  console.log("Admin created successfully");
};

createAdmin()
  .catch((err) => {
    console.error(`[create-admin] ${err.message}`);
    process.exitCode = 1;
  })
  .finally(() => mongoose.disconnect());
