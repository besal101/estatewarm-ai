import "reflect-metadata"; // required by NestJS decorators; must be imported first
import { NestFactory } from "@nestjs/core";
import { loadConfig } from "@estateswarm/config";
import { AppModule } from "./app.module.js";

const config = loadConfig();
const app = await NestFactory.create(AppModule);
// Browsers block calls to another origin unless the API allows it (CORS). Only the web app is allowed.
app.enableCors({ origin: config.WEB_ORIGIN });
app.enableShutdownHooks(); // lets AppModule close DB/Redis connections on Ctrl+C
if (config.PROV_LOCAL === "true") await app.listen(config.API_PORT,"127.0.0.1");
else await app.listen(config.API_PORT);
console.log(`API listening on http://localhost:${config.API_PORT}`);
