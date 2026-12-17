require("dotenv").config();

const mongoose = require("mongoose");
require("./models/admin.model");
const Admin = mongoose.model("Admin");
const bcrypt = require("bcrypt");

const MIGRATE_FLAG = "--migrate-existing";

const readSuperAdminEnv = () => {
  const email = (process.env.SUPER_ADMIN_EMAIL || "").trim();
  const password = process.env.SUPER_ADMIN_PASSWORD || "";
  const name = (process.env.SUPER_ADMIN_NAME || "").trim();

  const missing = [
    ["SUPER_ADMIN_EMAIL", email],
    ["SUPER_ADMIN_PASSWORD", password],
    ["SUPER_ADMIN_NAME", name],
  ]
    .filter(([, value]) => !value)
    .map(([key]) => key);

  if (missing.length) {
    throw new Error(
      `Missing required env var(s): ${missing.join(
        ", "
      )}. Set them in .env (or the shell) before running this script.`
    );
  }

  if (password.length < 8) {
    console.warn(
      "[create-admin] Warning: SUPER_ADMIN_PASSWORD is shorter than 8 characters."
    );
  }

  return { email, password, name };
};

const migrateExistingAdmins = async () => {
  const result = await Admin.updateMany(
    {},
    { $set: { isSuperAdmin: true, isActive: true } }
  );

  console.log(
    `[create-admin] Matched ${result.matchedCount} admin(s); promoted ${result.modifiedCount} to active super admin.`
  );
};

const upsertSuperAdmin = async () => {
  const { email, password, name } = readSuperAdminEnv();
  const hashedPassword = await bcrypt.hash(password, 10);
  const existingAdmin = await Admin.findOne({ email });

  if (existingAdmin) {
    await Admin.updateOne(
      { _id: existingAdmin._id },
      {
        $set: {
          name,
          password: hashedPassword,
          isSuperAdmin: true,
          isActive: true,
        },
        // Invalidate any sessions issued with the old password.
        $inc: { tokenVersion: 1 },
      }
    );
    console.log(
      `[create-admin] Updated existing admin ${email} and ensured super admin access.`
    );
    return;
  }

  await Admin.create({
    name,
    email,
    password: hashedPassword,
    accountType: "admin",
    isSuperAdmin: true,
    isActive: true,
  });

  console.log(`[create-admin] Created super admin ${email}.`);
};

const main = async () => {
  if (!process.env.MONGO_URI) {
    throw new Error("Missing required env var: MONGO_URI.");
  }

  await mongoose.connect(process.env.MONGO_URI);

  if (process.argv.includes(MIGRATE_FLAG)) {
    await migrateExistingAdmins();
  } else {
    await upsertSuperAdmin();
  }
};

main()
  .catch((err) => {
    console.error(`[create-admin] ${err.message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect().catch(() => {});
  });
