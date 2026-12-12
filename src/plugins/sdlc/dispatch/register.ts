import { registerFactoryClient } from "../../../ai-factory-core/client.js";
import { factoryClient } from "./factory-client.js";

registerFactoryClient(() => factoryClient);
