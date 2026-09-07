// Import the mongoose library to manage MongoDB connections and object schemas
import mongoose from 'mongoose';

// Read the MongoDB Connection URI from environment variables
const MONGODB_URI = process.env.MONGODB_URI;

/**
 * Global caching is used to maintain a single cached database connection
 * across serverless invocations and hot reloads in Next.js.
 * This prevents connection leaks and eliminates race conditions.
 */
interface MongooseCache {
  conn: typeof mongoose | null;
  promise: Promise<typeof mongoose> | null;
}

let cached: MongooseCache = (global as any).mongoose;

if (!cached) {
  cached = (global as any).mongoose = { conn: null, promise: null };
}

async function connectDB(): Promise<typeof mongoose> {
  if (!MONGODB_URI) {
    throw new Error('Please define the MONGODB_URI environment variable inside .env.local');
  }

  // 1. If an active connection exists and readyState is 1 (connected), reuse it immediately (0ms)
  if (cached.conn && mongoose.connection.readyState === 1) {
    return cached.conn;
  }

  // 2. If a connection attempt is already in progress, DO NOT reset it!
  // Concurrent requests must wait on the same pending promise instead of restarting it.
  if (!cached.promise) {
    const opts: mongoose.ConnectOptions = {
      bufferCommands: false, // Prevents hanging commands when connection is establishing
      maxPoolSize: 10,
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
    };

    cached.promise = mongoose.connect(MONGODB_URI, opts).then((mongooseInstance) => {
      cached.conn = mongooseInstance;
      return mongooseInstance;
    }).catch((err) => {
      // If connection fails, clear the promise so future calls can retry cleanly
      cached.promise = null;
      cached.conn = null;
      throw err;
    });
  }

  try {
    cached.conn = await cached.promise;
  } catch (e) {
    cached.promise = null;
    cached.conn = null;
    throw e;
  }

  return cached.conn;
}

export default connectDB;

