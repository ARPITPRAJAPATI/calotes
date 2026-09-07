// Import MongoClient class and ServerApiVersion enum from the official mongodb driver package
import { MongoClient, ServerApiVersion } from "mongodb";

// Retrieve the MongoDB Connection URI from environment variables
const uri = process.env.MONGODB_URI;

// Define connection configuration options for MongoClient instantiation
const options = {
  serverApi: {
    version: ServerApiVersion.v1,
    strict: false,
    deprecationErrors: true,
  },
};

// Declare module-scoped variables for the MongoClient instance and its connection promise wrapper
let client: MongoClient;
let clientPromise: Promise<MongoClient>;

// If the MONGODB_URI connection string is not defined
if (!uri) {
  // Assign a rejected promise payload to clientPromise notifying of configuration error
  clientPromise = Promise.reject(new Error('Invalid/Missing environment variable: "MONGODB_URI"')) as any;
  clientPromise.catch(() => { });
} else {
  let globalWithMongo = global as typeof globalThis & {
    _mongoClientPromise?: Promise<MongoClient>;
  };

  if (!globalWithMongo._mongoClientPromise) {
    client = new MongoClient(uri, options);
    globalWithMongo._mongoClientPromise = client.connect();
  }
  clientPromise = globalWithMongo._mongoClientPromise;
}

// Export the MongoClient connection promise.
// This allows sharing a single active client pool across all Next.js serverless functions.
export default clientPromise;

