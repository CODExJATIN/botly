module.exports = {
  apps: [
    {
      name: "botly-server",
      cwd: __dirname,
      script: "dist/server.js",
      kill_timeout: 25000,
      env: { NODE_ENV: "production" },
    },
  ],
};
