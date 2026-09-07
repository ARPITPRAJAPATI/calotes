// Import the core NextAuth package to handle configuration and initialization of Auth.js (v5)
import NextAuth from "next-auth";

// Import the MongoDB adapter for Auth.js to allow automatic persistence of OAuth accounts/sessions in MongoDB
import { MongoDBAdapter } from "@auth/mongodb-adapter";

// Import clientPromise which holds the connection singleton to MongoDB for Auth.js adapter use
import clientPromise from "@/lib/mongodb";

// Import our custom Mongoose connection utility to ensure we connect to MongoDB for custom Mongoose operations
import connectDB from "@/lib/db";

// Import the User model defined using Mongoose to query user data from the database
import User from "@/models/User";

// Import bcryptjs library to securely compare plaintext passwords with database hashed passwords
import bcrypt from "bcryptjs";

// Import basic configuration shared between auth.ts and edge middleware (next-auth callbacks, session config, pages)
import { authConfig } from "./auth.config";

// Import the Credentials provider to support custom username/email and password authentication
import Credentials from "next-auth/providers/credentials";

// Destructure handlers (GET/POST endpoints), auth (session retrieval function), and signIn/signOut helpers from NextAuth initialization
export const { handlers, auth, signIn, signOut } = NextAuth({
  // Spread all initial/shared configurations (callbacks, pages, session strategy) from auth.config
  ...authConfig,

  // Set the MongoDB adapter to use the verified MongoDB connection promise for Auth.js schema migrations
  adapter: MongoDBAdapter(clientPromise),

  // Configure authentication providers
  providers: [
    // Filter out the stub credentials provider defined in the edge-compatible config so we can define the full database-connected one here
    ...authConfig.providers.filter(p => p.id !== "credentials"),

    // Register our fully-functional credentials provider
    Credentials({
      // The authorize function runs when a user attempts to sign in via Credentials (email/password)
      async authorize(credentials) {
        // If email or password is not provided in the credentials object, abort the login process immediately
        if (!credentials?.email || !credentials?.password) return null;

        // Establish connection to MongoDB using Mongoose connection helper
        await connectDB();

        // Query the database for the user with the matching email address, explicitly selecting the password field (which is hidden by default in the schema)
        const user = await User.findOne({ email: (credentials.email as string).toLowerCase().trim() }).select("+password");

        // If no user is found with this email, or the user does not have a password (e.g. they registered via Google), deny authentication
        if (!user || !user.password) return null;

        // Compare the plaintext password input with the hashed password retrieved from the database
        const isPasswordMatch = await bcrypt.compare(
          credentials.password as string,
          user.password
        );

        // If password verification fails, return null to deny access
        if (!isPasswordMatch) return null;

        // On successful authentication, return user details that will be serialized into the JWT token and session
        return {
          id: user._id.toString(), // Convert MongoDB ObjectId to string format
          name: user.name,         // Attach name
          email: user.email,       // Attach email
          role: user.role,         // Attach role (important for admin page access control)
          image: user.avatar || user.image || `https://api.dicebear.com/7.x/initials/svg?seed=${encodeURIComponent(user.name || 'User')}`, // Fallback profile image selection
        };
      },
    }),
  ],

  callbacks: {
    ...authConfig.callbacks,
    // Seamlessly sync Google OAuth users with MongoDB user documents
    async signIn({ user, account }) {
      if (account?.provider === "google" && user.email) {
        try {
          await connectDB();
          const cleanEmail = user.email.toLowerCase().trim();
          let dbUser = await User.findOne({ email: cleanEmail });
          if (!dbUser) {
            await User.create({
              name: user.name || "Google User",
              email: cleanEmail,
              avatar: user.image || "",
              role: cleanEmail === "admin@calotes.com" ? "admin" : "customer",
            });
          }
        } catch (err) {
          console.error("Google signIn callback error:", err);
        }
      }
      return true;
    },
    // Override the jwt callback to fetch role from the database ONLY on initial sign-in.
    // On every subsequent request the role is already baked into the encrypted JWT — no DB needed.
    async jwt({ token, user, account, profile }) {
      // First, run the edge-compatible original jwt logic (which attaches user ID if present)
      let finalToken = token;
      if (authConfig.callbacks?.jwt) {
        finalToken = (await (authConfig.callbacks.jwt as any)({ token, user, account, profile })) || token;
      }

      // PERF FIX: Only query DB on initial sign-in (when `user` object is present).
      // `user` is only populated during the first login — all other token refreshes skip this block,
      // meaning we no longer hit MongoDB on every API call.
      if (user && finalToken.email) {
        try {
          await connectDB();
          const dbUser = await User.findOne(
            { email: finalToken.email.toLowerCase().trim() },
            { role: 1, _id: 1 }   // projection — only fetch the two fields we need
          ).lean();
          if (dbUser) {
            finalToken.role = dbUser.role || "customer";
            finalToken.id = dbUser._id.toString();
          }
        } catch (error) {
          console.error("Auth DB Fetch Error:", error);
        }
      }
      return finalToken;
    }
  },

  // Enable debug logging in development ONLY to prevent JWT internals from leaking in production logs
  debug: process.env.NODE_ENV !== 'production',
});
