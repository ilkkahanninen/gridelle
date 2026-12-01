import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./server";
import { defaultFolders } from "./session";

// The server speaks over standard input and output, which is how a client that starts it
// talks to it; anything to say besides goes to standard error.
createServer(defaultFolders())
  .connect(new StdioServerTransport())
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
