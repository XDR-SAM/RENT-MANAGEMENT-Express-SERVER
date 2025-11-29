// index.js
const express = require('express');
const admin = require('firebase-admin');
const { MongoClient, ObjectId } = require('mongodb');
const cors = require('cors');
require('dotenv').config();

const app = express();

// Middleware
app.use(cors({
  origin: process.env.FRONTEND_URL || '*',
  credentials: true
}));
app.use(express.json());

// Firebase Admin initialization
const serviceAccount = {
  type: process.env.FIREBASE_TYPE,
  project_id: process.env.FIREBASE_PROJECT_ID,
  private_key_id: process.env.FIREBASE_PRIVATE_KEY_ID,
  private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n'),
  client_email: process.env.FIREBASE_CLIENT_EMAIL,
  client_id: process.env.FIREBASE_CLIENT_ID,
  auth_uri: process.env.FIREBASE_AUTH_URI,
  token_uri: process.env.FIREBASE_TOKEN_URI,
  auth_provider_x509_cert_url: process.env.FIREBASE_AUTH_PROVIDER_CERT_URL,
  client_x509_cert_url: process.env.FIREBASE_CLIENT_CERT_URL,
  universe_domain: process.env.FIREBASE_UNIVERSE_DOMAIN
};

console.log('🔥 Initializing Firebase Admin...');
if (!admin.apps.length) {
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  console.log('✅ Firebase Admin initialized successfully');
} else {
  console.log('✅ Firebase Admin already initialized');
}

// MongoDB connection
const client = new MongoClient(process.env.MONGO_URI);
let db;

async function connectDB() {
  if (!db) {
    try {
      console.log('📦 Connecting to MongoDB...');
      await client.connect();
      db = client.db(process.env.DB_NAME || 'rent-management');
      console.log('✅ MongoDB connected successfully');
      console.log(`📊 Database: ${process.env.DB_NAME || 'rent-management'}`);
    } catch (error) {
      console.error('❌ MongoDB connection failed:', error.message);
      throw error;
    }
  }
  return db;
}

// Middleware to verify Firebase token
async function authMiddleware(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No token provided' });
    }
    
    const token = authHeader.split(' ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    req.user = decoded;
    next();
  } catch (err) {
    console.error('❌ Token verification failed:', err.message);
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

// Helper function to get user from DB
async function getUserByUid(uid) {
  const database = await connectDB();
  return database.collection('users').findOne({ firebaseUid: uid });
}

// Health check route
app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Rent Management API is running' });
});

// ==================== AUTH ROUTES ====================

// Verify token and get user info
app.post('/api/auth/verify-token', authMiddleware, async (req, res) => {
  try {
    const uid = req.user.uid;
    const user = await getUserByUid(uid);
    
    if (!user) {
      console.log(`ℹ️  User not found in DB: ${uid}`);
      return res.json({ status: 'not_found', uid, email: req.user.email });
    }
    
    console.log(`✅ User verified: ${user.email} (${user.role})`);
    res.json({ status: 'found', user });
  } catch (err) {
    console.error('❌ Verify token error:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== USER ROUTES ====================

// Create new user (owner or tenant)
app.post('/api/users', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const uid = req.user.uid;
    const { role, name, nid, email, phone, bariNumber } = req.body;
    
    // Validation
    if (!role || !['owner', 'tenant'].includes(role)) {
      return res.status(400).json({ error: 'Invalid role' });
    }
    if (!name || !nid || !email || !phone) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    
    // Check if user already exists
    const existing = await database.collection('users').findOne({ firebaseUid: uid });
    if (existing) {
      console.log(`⚠️  User already exists: ${email}`);
      return res.status(400).json({ error: 'User already exists' });
    }
    
    // Create user document
    const userDoc = {
      firebaseUid: uid,
      role,
      name,
      nid,
      email,
      phone,
      ...(role === 'owner' && bariNumber ? { bariNumber } : {}),
      createdAt: new Date()
    };
    
    const result = await database.collection('users').insertOne(userDoc);
    console.log(`✅ New user created: ${email} (${role})`);
    res.json({ success: true, insertedId: result.insertedId, user: userDoc });
  } catch (err) {
    console.error('❌ Create user error:', err.message);
    res.status(500).json({ error: 'Failed to create user' });
  }
});

// Get user by ID
app.get('/api/users/:id', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await database.collection('users').findOne({ _id: new ObjectId(req.params.id) });
    
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    res.json(user);
  } catch (err) {
    console.error('❌ Get user error:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== FLAT ROUTES ====================

// Get all flats with optional filters
app.get('/api/flats', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const { bariNumber, floor, isRented, ownerId } = req.query;
    
    const filter = {};
    if (bariNumber) filter.bariNumber = bariNumber;
    if (floor) filter.floor = parseInt(floor);
    if (isRented !== undefined) filter.isRented = isRented === 'true';
    if (ownerId) filter.ownerId = new ObjectId(ownerId);
    
    const flats = await database.collection('flats').find(filter).toArray();
    console.log(`📋 Retrieved ${flats.length} flats`);
    res.json(flats);
  } catch (err) {
    console.error('❌ Get flats error:', err.message);
    res.status(500).json({ error: 'Failed to fetch flats' });
  }
});

// Create new flat (owner only)
app.post('/api/flats', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can create flats' });
    }
    
    const { bariNumber, floor, roomNumber, rentAmount } = req.body;
    
    // Validation
    if (!bariNumber || !floor || !roomNumber || !rentAmount) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    
    // Check duplicate flat
    const existing = await database.collection('flats').findOne({ 
      bariNumber, 
      floor: parseInt(floor), 
      roomNumber 
    });
    
    if (existing) {
      console.log(`⚠️  Flat already exists: ${bariNumber} - ${roomNumber}`);
      return res.status(400).json({ error: 'Flat already exists' });
    }
    
    const flatDoc = {
      ownerId: user._id,
      bariNumber,
      floor: parseInt(floor),
      roomNumber,
      rentAmount: parseFloat(rentAmount),
      isRented: false,
      currentTenantId: null,
      createdAt: new Date()
    };
    
    const result = await database.collection('flats').insertOne(flatDoc);
    console.log(`✅ New flat created: ${bariNumber} - ${roomNumber}`);
    res.json({ success: true, insertedId: result.insertedId, flat: flatDoc });
  } catch (err) {
    console.error('❌ Create flat error:', err.message);
    res.status(500).json({ error: 'Failed to create flat' });
  }
});

// Update flat (owner only)
app.put('/api/flats/:id', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can update flats' });
    }
    
    const flatId = new ObjectId(req.params.id);
    const flat = await database.collection('flats').findOne({ _id: flatId });
    
    if (!flat) {
      return res.status(404).json({ error: 'Flat not found' });
    }
    
    if (flat.ownerId.toString() !== user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to update this flat' });
    }
    
    const { floor, roomNumber, rentAmount } = req.body;
    const updateDoc = {};
    
    if (floor !== undefined) updateDoc.floor = parseInt(floor);
    if (roomNumber) updateDoc.roomNumber = roomNumber;
    if (rentAmount !== undefined) updateDoc.rentAmount = parseFloat(rentAmount);
    
    await database.collection('flats').updateOne(
      { _id: flatId },
      { $set: updateDoc }
    );
    
    console.log(`✅ Flat updated: ${flat.roomNumber}`);
    res.json({ success: true, message: 'Flat updated' });
  } catch (err) {
    console.error('❌ Update flat error:', err.message);
    res.status(500).json({ error: 'Failed to update flat' });
  }
});

// Delete flat (owner only)
app.delete('/api/flats/:id', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can delete flats' });
    }
    
    const flatId = new ObjectId(req.params.id);
    const flat = await database.collection('flats').findOne({ _id: flatId });
    
    if (!flat) {
      return res.status(404).json({ error: 'Flat not found' });
    }
    
    if (flat.ownerId.toString() !== user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to delete this flat' });
    }
    
    if (flat.isRented) {
      return res.status(400).json({ error: 'Cannot delete rented flat' });
    }
    
    await database.collection('flats').deleteOne({ _id: flatId });
    console.log(`✅ Flat deleted: ${flat.roomNumber}`);
    res.json({ success: true, message: 'Flat deleted' });
  } catch (err) {
    console.error('❌ Delete flat error:', err.message);
    res.status(500).json({ error: 'Failed to delete flat' });
  }
});

// ==================== PAYMENT ROUTES ====================

// Create payment (tenant only)
app.post('/api/payments', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'tenant') {
      return res.status(403).json({ error: 'Only tenants can make payments' });
    }
    
    const { flatId, amount, method } = req.body;
    
    // Validation
    if (!flatId || !amount || !method) {
      return res.status(400).json({ error: 'Missing required fields' });
    }
    
    if (!['cash', 'bkash'].includes(method)) {
      return res.status(400).json({ error: 'Invalid payment method' });
    }
    
    // Reserve flat atomically
    const flat = await database.collection('flats').findOneAndUpdate(
      { _id: new ObjectId(flatId), isRented: false },
      { $set: { isRented: 'reserved' } },
      { returnDocument: 'after' }
    );
    
    if (!flat.value) {
      console.log(`⚠️  Flat not available for payment: ${flatId}`);
      return res.status(400).json({ error: 'Flat is not available' });
    }
    
    const paymentDoc = {
      flatId: new ObjectId(flatId),
      tenantId: user._id,
      ownerId: flat.value.ownerId,
      amount: parseFloat(amount),
      method,
      status: 'pending',
      createdAt: new Date(),
      paidAt: null
    };
    
    const result = await database.collection('payments').insertOne(paymentDoc);
    console.log(`💰 Payment created: ৳${amount} by ${user.name} (${method})`);
    res.json({ success: true, paymentId: result.insertedId, payment: paymentDoc });
  } catch (err) {
    console.error('❌ Create payment error:', err.message);
    res.status(500).json({ error: 'Failed to create payment' });
  }
});

// Get owner's pending payments
app.get('/api/payments/owner', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can view this' });
    }
    
    const payments = await database.collection('payments').aggregate([
      { $match: { ownerId: user._id, status: 'pending' } },
      {
        $lookup: {
          from: 'users',
          localField: 'tenantId',
          foreignField: '_id',
          as: 'tenant'
        }
      },
      {
        $lookup: {
          from: 'flats',
          localField: 'flatId',
          foreignField: '_id',
          as: 'flat'
        }
      },
      { $unwind: '$tenant' },
      { $unwind: '$flat' }
    ]).toArray();
    
    console.log(`💳 Retrieved ${payments.length} pending payments for owner`);
    res.json(payments);
  } catch (err) {
    console.error('❌ Get owner payments error:', err.message);
    res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// Confirm payment (owner only)
app.put('/api/payments/:id/confirm', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can confirm payments' });
    }
    
    const paymentId = new ObjectId(req.params.id);
    const payment = await database.collection('payments').findOne({ _id: paymentId });
    
    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }
    
    if (payment.ownerId.toString() !== user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    
    if (payment.status !== 'pending') {
      return res.status(400).json({ error: 'Payment already processed' });
    }
    
    // Update payment status
    await database.collection('payments').updateOne(
      { _id: paymentId },
      { $set: { status: 'paid', paidAt: new Date() } }
    );
    
    // Update flat status
    await database.collection('flats').updateOne(
      { _id: payment.flatId },
      { $set: { isRented: true, currentTenantId: payment.tenantId } }
    );
    
    console.log(`✅ Payment confirmed: ৳${payment.amount}`);
    res.json({ success: true, message: 'Payment confirmed' });
  } catch (err) {
    console.error('❌ Confirm payment error:', err.message);
    res.status(500).json({ error: 'Failed to confirm payment' });
  }
});

// Cancel payment (owner only)
app.put('/api/payments/:id/cancel', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can cancel payments' });
    }
    
    const paymentId = new ObjectId(req.params.id);
    const payment = await database.collection('payments').findOne({ _id: paymentId });
    
    if (!payment) {
      return res.status(404).json({ error: 'Payment not found' });
    }
    
    if (payment.ownerId.toString() !== user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized' });
    }
    
    if (payment.status !== 'pending') {
      return res.status(400).json({ error: 'Payment already processed' });
    }
    
    // Update payment status
    await database.collection('payments').updateOne(
      { _id: paymentId },
      { $set: { status: 'cancelled' } }
    );
    
    // Release flat reservation
    await database.collection('flats').updateOne(
      { _id: payment.flatId },
      { $set: { isRented: false } }
    );
    
    console.log(`❌ Payment cancelled: ৳${payment.amount}`);
    res.json({ success: true, message: 'Payment cancelled' });
  } catch (err) {
    console.error('❌ Cancel payment error:', err.message);
    res.status(500).json({ error: 'Failed to cancel payment' });
  }
});

// Get tenant payments
app.get('/api/tenant/payments', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'tenant') {
      return res.status(403).json({ error: 'Only tenants can view this' });
    }
    
    const payments = await database.collection('payments').aggregate([
      { $match: { tenantId: user._id } },
      {
        $lookup: {
          from: 'flats',
          localField: 'flatId',
          foreignField: '_id',
          as: 'flat'
        }
      },
      { $unwind: '$flat' },
      { $sort: { createdAt: -1 } }
    ]).toArray();
    
    console.log(`💳 Retrieved ${payments.length} payments for tenant`);
    res.json(payments);
  } catch (err) {
    console.error('❌ Get tenant payments error:', err.message);
    res.status(500).json({ error: 'Failed to fetch payments' });
  }
});

// ==================== DASHBOARD ROUTES ====================

// Owner dashboard stats
app.get('/api/dashboard/owner', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'owner') {
      return res.status(403).json({ error: 'Only owners can view this' });
    }
    
    // Get all flats
    const flats = await database.collection('flats').find({ ownerId: user._id }).toArray();
    
    // Get this month's earnings
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    
    const monthlyEarnings = await database.collection('payments').aggregate([
      {
        $match: {
          ownerId: user._id,
          status: 'paid',
          paidAt: { $gte: startOfMonth }
        }
      },
      {
        $group: {
          _id: null,
          total: { $sum: '$amount' }
        }
      }
    ]).toArray();
    
    const totalFlats = flats.length;
    const rentedFlats = flats.filter(f => f.isRented === true).length;
    const availableFlats = flats.filter(f => f.isRented === false).length;
    const monthlyTotal = monthlyEarnings[0]?.total || 0;
    
    console.log(`📊 Owner dashboard: ${totalFlats} flats, ৳${monthlyTotal} earnings`);
    res.json({
      totalFlats,
      rentedFlats,
      availableFlats,
      monthlyEarnings: monthlyTotal,
      flats
    });
  } catch (err) {
    console.error('❌ Owner dashboard error:', err.message);
    res.status(500).json({ error: 'Failed to fetch dashboard data' });
  }
});

// Tenant dashboard stats
app.get('/api/dashboard/tenant', authMiddleware, async (req, res) => {
  try {
    const database = await connectDB();
    const user = await getUserByUid(req.user.uid);
    
    if (!user || user.role !== 'tenant') {
      return res.status(403).json({ error: 'Only tenants can view this' });
    }
    
    // Get tenant's current flat
    const currentFlat = await database.collection('flats').findOne({ currentTenantId: user._id });
    
    // Get pending payments
    const pendingPayments = await database.collection('payments').find({
      tenantId: user._id,
      status: 'pending'
    }).toArray();
    
    // Get payment history
    const paymentHistory = await database.collection('payments').find({
      tenantId: user._id,
      status: 'paid'
    }).sort({ paidAt: -1 }).limit(5).toArray();
    
    console.log(`📊 Tenant dashboard: ${pendingPayments.length} pending payments`);
    res.json({
      currentFlat,
      pendingPayments,
      paymentHistory
    });
  } catch (err) {
    console.error('❌ Tenant dashboard error:', err.message);
    res.status(500).json({ error: 'Failed to fetch dashboard data' });
  }
});

// ==================== SERVER START ====================

// For Vercel serverless
if (process.env.VERCEL) {
  module.exports = app;
} else {
  // For local development
  const PORT = process.env.PORT || 5000;
  
  connectDB()
    .then(() => {
      app.listen(PORT, () => {
        console.log('========================================');
        console.log('🚀 Server is running!');
        console.log(`📡 Port: ${PORT}`);
        console.log(`🌐 URL: http://localhost:${PORT}`);
        console.log('========================================');
      });
    })
    .catch((error) => {
      console.error('========================================');
      console.error('❌ Failed to start server');
      console.error('Error:', error.message);
      console.error('========================================');
      process.exit(1);
    });
}
