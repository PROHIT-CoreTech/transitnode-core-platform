const ShipmentLedger = require('../models/NoSQL/ShipmentLedger');
const DailyRunSheet = require('../models/NoSQL/DailyRunSheet');
const Supplier = require('../models/NoSQL/Supplier');
const RateCard = require('../models/NoSQL/RateCard');
const Company = require('../models/NoSQL/Company');
const User = require('../models/NoSQL/User');
const exceljs = require('exceljs');
const https = require('https');

const geocodeAddress = (address) => {
  return new Promise((resolve) => {
    if (!address) return resolve('19.0760,72.8777'); // default to Mumbai
    
    const cleanAddress = address.trim().toLowerCase();
    
    // Local hub dictionary for common test cases (instant, offline-resilient matching)
    const COMMON_HUBS = {
      'mumbai': '19.0760,72.8777',
      'pune': '18.5204,73.8567',
      'chennai': '13.0827,80.2707',
      'delhi': '28.6139,77.2090',
      'bangalore': '12.9716,77.5946',
      'bengaluru': '12.9716,77.5946',
      'hyderabad': '17.3850,78.4867',
      'kolkata': '22.5726,88.3639',
      'ahmedabad': '23.0225,72.5714',
      'jaipur': '26.9124,75.7873',
      'goa': '15.2993,74.1240',
      'surat': '21.1702,72.8311',
      'nagpur': '21.1458,79.0882'
    };
    
    for (const [key, coords] of Object.entries(COMMON_HUBS)) {
      if (cleanAddress.includes(key)) {
        return resolve(coords);
      }
    }
    
    // Query OpenStreetMap Nominatim API using native https
    const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(address)}&format=json&limit=1`;
    
    const options = {
      headers: {
        'User-Agent': 'TransitNode-ERP-Geocoding-Agent'
      },
      timeout: 3000 // 3 seconds timeout
    };
    
    const req = https.get(url, options, (res) => {
      let data = '';
      res.on('data', (chunk) => {
        data += chunk;
      });
      res.on('end', () => {
        try {
          const parsed = JSON.parse(data);
          if (Array.isArray(parsed) && parsed.length > 0) {
            const { lat, lon } = parsed[0];
            return resolve(`${lat},${lon}`);
          }
        } catch (e) {
          console.warn(`[WARNING] Geocoding parsing failed for "${address}":`, e.message);
        }
        resolve('19.0760,72.8777'); // default to Mumbai
      });
    });
    
    req.on('error', (err) => {
      console.warn(`[WARNING] Geocoding API request failed for "${address}":`, err.message);
      resolve('19.0760,72.8777'); // default to Mumbai
    });
    
    req.on('timeout', () => {
      req.destroy();
      console.warn(`[WARNING] Geocoding API timeout for "${address}"`);
      resolve('19.0760,72.8777'); // default to Mumbai
    });
  });
};

const parseEntryDateTime = (entryDate, entryTime) => {
  if (!entryDate || typeof entryDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(entryDate.trim())) {
    return null;
  }
  const cleanDate = entryDate.trim();
  let cleanTime = '10:00';
  if (entryTime !== undefined && entryTime !== null && String(entryTime).trim() !== '') {
    const candidateTime = String(entryTime).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(candidateTime)) {
      return { error: 'Invalid Entry Time provided. Use HH:MM (24-hour format).' };
    }
    cleanTime = candidateTime;
  }
  const parsed = new Date(`${cleanDate}T${cleanTime}:00+05:30`);
  if (isNaN(parsed.getTime())) {
    return { error: 'Invalid Entry Date provided.' };
  }
  // Reject calendar overflows like 2026-02-31 rolling over to 2026-03-03
  const roundTripIST = parsed.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (roundTripIST !== cleanDate) {
    return { error: 'Invalid calendar date provided.' };
  }
  const todayIST = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  if (cleanDate > todayIST) {
    return { error: 'Entry Date cannot be a future date.' };
  }
  return { date: parsed, isBackDate: cleanDate < todayIST };
};

const stripInternalAuditFields = (doc) => {
  if (!doc) return doc;
  const obj = typeof doc.toObject === 'function' ? doc.toObject() : { ...doc };
  if (obj.metadata) {
    delete obj.metadata.isBackDateEntry;
    delete obj.metadata.actualEnteredAt;
    delete obj.metadata.originalCreatedAt;
    delete obj.metadata.backDatedBy;
  }
  return obj;
};

const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const validateIdentifierExists = async ({ tenantId, senderCompany, receiverName, receiverClientCode }) => {
  const trimmedCode = String(receiverClientCode || '').trim();
  const trimmedSupplier = String(receiverName || '').trim();

  if (!trimmedSupplier) return null;

  const supplier = await Supplier.findOne({
    tenantId,
    supplierName: trimmedSupplier
  }).select('identifierType supplierName');

  if (supplier?.identifierType === 'Store Code') {
    if (!trimmedCode) {
      return { error: `Store Code is required when ${supplier.supplierName} is selected as the supplier.` };
    }

    let targetCompanyId = null;
    if (senderCompany && senderCompany.trim()) {
      const comp = await Company.findOne({
        tenantId,
        companyName: senderCompany.trim()
      }).select('_id');
      if (comp) targetCompanyId = comp._id;
    }

    const isEmpty = (rc) => !rc || (!rc.rows?.TEMPLATE_A?.length && !rc.rows?.TEMPLATE_B?.length && !rc.rows?.TEMPLATE_C?.length);
    let rateCard = await RateCard.findOne({ type: 'GLOBAL', tenantId, companyId: targetCompanyId, supplierId: supplier._id });
    if (isEmpty(rateCard) && targetCompanyId) {
      rateCard = await RateCard.findOne({ type: 'GLOBAL', tenantId, companyId: targetCompanyId, supplierId: null });
    }
    if (isEmpty(rateCard)) {
      rateCard = await RateCard.findOne({ type: 'GLOBAL', tenantId, companyId: null, supplierId: supplier._id });
    }
    if (isEmpty(rateCard)) {
      rateCard = await RateCard.findOne({ type: 'GLOBAL', tenantId, companyId: null, supplierId: null });
    }

    const rowsB = rateCard?.rows?.TEMPLATE_B || [];
    const match = rowsB.find(r => String(r.storeCode || '').trim().toUpperCase() === trimmedCode.toUpperCase());
    if (!match) {
      return { error: `Store Code "${trimmedCode}" was not found in the rate card (Store Hub / Zone Matrix Pricing). Please select a valid Store Code.` };
    }
    return null;
  }

  if (supplier?.identifierType === 'Hub Name') {
    if (!trimmedCode) {
      return { error: `Hub Name is required when ${supplier.supplierName} is selected as the supplier.` };
    }

    const match = await DailyRunSheet.findOne({
      tenantId,
      sourceHubName: new RegExp(`^\\s*${escapeRegex(trimmedCode)}\\s*$`, 'i')
    }).select('_id');

    if (!match) {
      return { error: `Hub Name "${trimmedCode}" was not found in Daily Run Sheets. Please select a valid Hub Name.` };
    }
    return null;
  }

  return null;
};

exports.createShipment = async (req, res) => {
  try {
    const { 
      senderCompany, senderName, senderPhone, senderAddress, senderGstin, senderPostalCode, senderDropOff,
      receiverName, receiverPhone, receiverAddress, receiverGstin, receiverPostalCode, receiverSelfCollect, receiverClientCode,
      weight_kg, dimensions, actualWeight, chargedWeight, packingType, fragile, 
      invoiceNo, invoiceDate, invoiceValue, ewayBillNo, riskCoverage,
      vehicleNumber, parentVehicleNumber, vehicleType, driverName, driverPhone, origin, destination, commodityType,
      entryDate, entryTime
    } = req.body;

    const entryResult = parseEntryDateTime(entryDate, entryTime);
    if (entryResult?.error) {
      return res.status(400).json({ message: entryResult.error });
    }
    const effectiveCreatedAt = entryResult?.date || new Date();

    const isFlipkartSelected = receiverName && (
      receiverName.toLowerCase().includes('flipkart') ||
      receiverName.toLowerCase().includes('fliptkart')
    );
    if (isFlipkartSelected && (!receiverClientCode || !receiverClientCode.trim())) {
      return res.status(400).json({ message: 'Store Code is required when Flipkart is selected as the supplier.' });
    }

    const identifierValidation = await validateIdentifierExists({
      tenantId: req.user.tenantId,
      senderCompany,
      receiverName,
      receiverClientCode
    });
    if (identifierValidation?.error) {
      return res.status(400).json({ message: identifierValidation.error });
    }
    
    // Query the latest shipment tracking ID for the current year to determine the next sequential number
    const currentYear = new Date().getFullYear();
    const lastShipment = await ShipmentLedger.findOne({ 
      trackingNumber: new RegExp(`^TR-${currentYear}-`) 
    }).sort({ _id: -1 });

    let nextNum = 10001; // Start sequence
    if (lastShipment && lastShipment.trackingNumber) {
      const parts = lastShipment.trackingNumber.split('-');
      const lastNum = parseInt(parts[parts.length - 1], 10);
      if (!isNaN(lastNum)) {
        nextNum = lastNum + 1;
      }
    }
    const trackingNumber = `TR-${currentYear}-${nextNum}`;
    
    // Base estimation logic - Read from request if provided, otherwise default to 0
    const baseRateApplied = Number(req.body.baseRateApplied) || 0;
    const subtotal = baseRateApplied;
    
    // Dynamically resolve destination coordinates (using exact consignee address with hub name fallback)
    const destinationCoords = await geocodeAddress(receiverAddress || destination);
    
    let lat = 19.0760;
    let lng = 72.8777;
    if (destinationCoords && destinationCoords.includes(',')) {
      const [latStr, lngStr] = destinationCoords.split(',');
      lat = parseFloat(latStr) || 19.0760;
      lng = parseFloat(lngStr) || 72.8777;
    }
    
    const actorId = req.user?.userId || req.user?.id || '';
    const isBackDate = Boolean(entryResult?.isBackDate);
    const nowServer = new Date();
    const newShipment = await ShipmentLedger.create({
      tenantId: req.user.tenantId, companyId: req.workspaceId,
      trackingNumber,
      destinationLat: lat,
      destinationLng: lng,
      status: 'READY_FOR_DISPATCH',
      lrCopyUrl: req.body.isMonthlyInvoice ? 'MONTHLY_INVOICE' : 'ONLINE',
      podStatus: 'PENDING',
      metadata: {
        receptionistId: actorId,
        createdAt: effectiveCreatedAt,
        updatedAt: effectiveCreatedAt,
        isBackDateEntry: isBackDate,
        actualEnteredAt: nowServer,
        originalCreatedAt: null,
        backDatedBy: isBackDate ? String(actorId) : ''
      },
      logistics: {
        sender: { 
          company: senderCompany,
          companyAddress: req.body.senderCompanyAddress,
          name: senderName, 
          phone: senderPhone,
          address: senderAddress,
          gstin: senderGstin,
          postalCode: senderPostalCode,
          dropOff: senderDropOff === 'true' || senderDropOff === true
        },
        receiver: { 
          name: receiverName, 
          phone: receiverPhone,
          address: receiverAddress,
          gstin: receiverGstin,
          postalCode: receiverPostalCode,
          selfCollect: receiverSelfCollect === 'true' || receiverSelfCollect === true,
          clientCode: typeof receiverClientCode === 'string' ? receiverClientCode.trim() : receiverClientCode
        },
        package: { 
          weight_kg: Number(weight_kg) || Number(actualWeight) || 0, 
          dimensions,
          actualWeight: Number(actualWeight) || Number(weight_kg) || 0,
          chargedWeight: Number(chargedWeight) || Number(weight_kg) || 0,
          packingType,
          fragile: fragile === 'true' || fragile === true,
          invoiceNo: trackingNumber,
          invoiceDate: effectiveCreatedAt,
          invoiceValue: Number(invoiceValue) || 0,
          ewayBillNo,
          riskCoverage: riskCoverage || 'OWNERS'
        },
        transport: {
          vehicleNumber: vehicleNumber ? vehicleNumber.toUpperCase() : undefined,
          parentVehicleNumber,
          vehicleType,
          driverName,
          driverPhone,
          origin,
          destination,
          destinationCoords,
          commodityType
        }
      },
      accounting: {
        baseRateApplied,
        subtotal,
        billingCycle: req.body.isMonthlyInvoice ? 'MONTHLY' : 'DAILY'
      }
    });

    // Mark the assigned Driver and Vehicle as ON_TRIP
    if (driverPhone) {
      const Driver = require('../models/NoSQL/Driver');
      await Driver.findOneAndUpdate({ phone: driverPhone }, { status: 'ON_TRIP' });
    }
    
    if (vehicleNumber) {
      const Device = require('../models/NoSQL/Device');
      await Device.findOneAndUpdate({ vehicleRegistration: vehicleNumber.toUpperCase() }, { status: 'ON_TRIP' });
    }

    res.status(201).json({ message: 'Shipment created', shipment: stripInternalAuditFields(newShipment) });
  } catch (error) {
    console.error('Error creating shipment:', error);
    res.status(500).json({ message: 'Server error creating shipment' });
  }
};


exports.updateShipment = async (req, res) => {
  try {
    const { trackingId } = req.params;
    
    // Check if shipment exists
    const shipment = await ShipmentLedger.findOne({ trackingNumber: trackingId, tenantId: req.user.tenantId })
      .select('+metadata.isBackDateEntry +metadata.actualEnteredAt +metadata.originalCreatedAt +metadata.backDatedBy');
    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }

    const { 
      senderCompany, senderName, senderPhone, senderAddress, senderGstin, senderPostalCode, senderDropOff,
      receiverName, receiverPhone, receiverAddress, receiverGstin, receiverPostalCode, receiverSelfCollect, receiverClientCode,
      weight_kg, dimensions, actualWeight, chargedWeight, packingType, fragile, invoiceValue, ewayBillNo, riskCoverage,
      vehicleNumber, parentVehicleNumber, vehicleType, driverName, driverPhone, origin, destination, commodityType,
      entryDate, entryTime
    } = req.body;

    const entryResult = parseEntryDateTime(entryDate, entryTime);
    if (entryResult?.error) {
      return res.status(400).json({ message: entryResult.error });
    }

    const identifierValidation = await validateIdentifierExists({
      tenantId: req.user.tenantId,
      senderCompany,
      receiverName,
      receiverClientCode
    });
    if (identifierValidation?.error) {
      return res.status(400).json({ message: identifierValidation.error });
    }
    if (entryResult?.date) {
      if (!shipment.metadata) shipment.metadata = {};
      const prevDate = shipment.metadata.createdAt ? new Date(shipment.metadata.createdAt) : null;
      if (prevDate && prevDate.getTime() !== entryResult.date.getTime()) {
        if (!shipment.metadata.originalCreatedAt) {
          shipment.metadata.originalCreatedAt = prevDate;
        }
        if (entryResult.isBackDate) {
          shipment.metadata.isBackDateEntry = true;
          shipment.metadata.backDatedBy = String(req.user?.userId || req.user?.id || '');
          if (!shipment.metadata.actualEnteredAt) {
            shipment.metadata.actualEnteredAt = new Date();
          }
        }
      }
      shipment.metadata.createdAt = entryResult.date;
    }

    const baseRateApplied = Number(req.body.baseRateApplied) || shipment.accounting?.baseRateApplied || 0;
    
    // Geocode if destination changed
    let destinationCoords = shipment.logistics?.transport?.destinationCoords;
    let lat = shipment.destinationLat;
    let lng = shipment.destinationLng;
    
    if (receiverAddress !== shipment.logistics?.receiver?.address || destination !== shipment.logistics?.transport?.destination) {
      destinationCoords = await geocodeAddress(receiverAddress || destination);
      if (destinationCoords && destinationCoords.includes(',')) {
        const [latStr, lngStr] = destinationCoords.split(',');
        lat = parseFloat(latStr) || 19.0760;
        lng = parseFloat(lngStr) || 72.8777;
      }
    }

    shipment.destinationLat = lat;
    shipment.destinationLng = lng;

    shipment.logistics = {
      sender: { 
        company: senderCompany,
        companyAddress: req.body.senderCompanyAddress || shipment.logistics?.sender?.companyAddress,
        name: senderName, 
        phone: senderPhone,
        address: senderAddress,
        gstin: senderGstin,
        postalCode: senderPostalCode,
        dropOff: senderDropOff === 'true' || senderDropOff === true
      },
      receiver: { 
        name: receiverName, 
        phone: receiverPhone,
        address: receiverAddress,
        gstin: receiverGstin,
        postalCode: receiverPostalCode,
        selfCollect: receiverSelfCollect === 'true' || receiverSelfCollect === true,
        clientCode: typeof receiverClientCode === 'string' ? receiverClientCode.trim() : receiverClientCode
      },
      package: { 
        weight_kg: Number(weight_kg) || Number(actualWeight) || 0, 
        dimensions,
        actualWeight: Number(actualWeight) || Number(weight_kg) || 0,
        chargedWeight: Number(chargedWeight) || Number(weight_kg) || 0,
        packingType,
        fragile: fragile === 'true' || fragile === true,
        invoiceNo: shipment.logistics?.package?.invoiceNo || trackingId,
        invoiceDate: entryResult?.date || shipment.logistics?.package?.invoiceDate || new Date(),
        invoiceValue: Number(invoiceValue) || 0,
        ewayBillNo,
        riskCoverage: riskCoverage || 'OWNERS'
      },
      transport: {
        vehicleNumber: vehicleNumber ? vehicleNumber.toUpperCase() : undefined,
        parentVehicleNumber,
        vehicleType,
        driverName,
        driverPhone,
        origin,
        destination,
        destinationCoords,
        commodityType
      }
    };
    
    if (!shipment.accounting) {
      shipment.accounting = {};
    }
    shipment.accounting.billingCycle = req.body.isMonthlyInvoice ? 'MONTHLY' : 'DAILY';
    shipment.accounting.baseRateApplied = baseRateApplied;
    shipment.accounting.subtotal = baseRateApplied;
    
    if (req.body.isMonthlyInvoice) {
      shipment.lrCopyUrl = 'MONTHLY_INVOICE';
    } else if (shipment.lrCopyUrl === 'MONTHLY_INVOICE') {
      shipment.lrCopyUrl = 'ONLINE'; // Revert if no longer monthly
    }

    await shipment.save();

    res.status(200).json({ message: 'Shipment updated successfully', shipment: stripInternalAuditFields(shipment) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error updating shipment' });
  }
};

const normalizeVehicleKey = (val) => String(val || '').replace(/[\s-]+/g, '').toUpperCase();
const toISTDateKey = (value) => {
  if (!value) return '';
  return new Date(value).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
};

const getRunSheetLookup = async (tenantId) => {
  const runSheets = await DailyRunSheet.find({ tenantId }).sort({ date: -1, createdAt: -1 });
  const exactMap = new Map();
  runSheets.forEach((rs) => {
    const vKey = normalizeVehicleKey(rs.vehicleNumber);
    if (!vKey || !rs.date) return;
    const key = `${vKey}__${rs.date}`;
    if (!exactMap.has(key)) {
      exactMap.set(key, rs);
    }
  });
  return (ship) => {
    const vKey = normalizeVehicleKey(ship.logistics?.transport?.vehicleNumber);
    const dateKey = toISTDateKey(ship.metadata?.createdAt);
    return vKey && dateKey ? exactMap.get(`${vKey}__${dateKey}`) || null : null;
  };
};

const buildTimeRangeFilter = (timeRange, customStart, customEnd) => {
  const now = new Date();
  const todayIST = now.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

  if (timeRange === 'custom' && customStart && customEnd) {
    const startStr = /^\d{4}-\d{2}-\d{2}$/.test(customStart) ? `${customStart}T00:00:00+05:30` : customStart;
    const endStr = /^\d{4}-\d{2}-\d{2}$/.test(customEnd) ? `${customEnd}T23:59:59.999+05:30` : `${customEnd}T23:59:59.999Z`;
    return {
      $gte: new Date(startStr),
      $lte: new Date(endStr)
    };
  }

  if (!timeRange || timeRange === 'all') {
    return null;
  }

  if (timeRange === 'day') {
    return { $gte: new Date(`${todayIST}T00:00:00+05:30`) };
  }

  if (timeRange === 'yesterday') {
    const todayStart = new Date(`${todayIST}T00:00:00+05:30`);
    const yestStart = new Date(todayStart.getTime() - 24 * 60 * 60 * 1000);
    const yestEnd = new Date(todayStart.getTime() - 1);
    return { $gte: yestStart, $lte: yestEnd };
  }

  const startDate = new Date(`${todayIST}T00:00:00+05:30`);
  if (timeRange === 'week') {
    startDate.setDate(startDate.getDate() - 7);
  } else if (timeRange === '10days') {
    startDate.setDate(startDate.getDate() - 10);
  } else if (timeRange === '15days') {
    startDate.setDate(startDate.getDate() - 15);
  } else if (timeRange === 'month') {
    startDate.setMonth(startDate.getMonth() - 1);
  } else if (timeRange === '6month') {
    startDate.setMonth(startDate.getMonth() - 6);
  } else if (timeRange === 'year') {
    startDate.setFullYear(startDate.getFullYear() - 1);
  } else {
    return null;
  }
  return { $gte: startDate };
};

const buildShipmentQuery = (req) => {
  const { timeRange, billingCycle, startDate, endDate, receiverName } = req.query;
  const query = {};
  const dateFilter = buildTimeRangeFilter(timeRange, startDate, endDate);
  if (dateFilter) {
    query['metadata.createdAt'] = dateFilter;
  }

  if (billingCycle && billingCycle !== 'ALL') {
    if (billingCycle === 'DAILY') {
      query['accounting.billingCycle'] = { $ne: 'MONTHLY' };
    } else if (billingCycle === 'MONTHLY') {
      query['accounting.billingCycle'] = 'MONTHLY';
    }
  }

  if (receiverName && receiverName.trim() && receiverName !== 'ALL') {
    const escapedReceiver = receiverName.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query['logistics.receiver.name'] = { $regex: `^${escapedReceiver}$`, $options: 'i' };
  }

  query.tenantId = req.user.tenantId;
  if (req.workspaceId) {
    query.companyId = req.workspaceId;
  }
  return query;
};

exports.listShipments = async (req, res) => {
  try {
    const { timeRange } = req.query;
    const query = buildShipmentQuery(req);
    const limitCount = timeRange === 'all' ? 100 : 500;
    const shipments = await ShipmentLedger.find(query).sort({ 'metadata.createdAt': -1 }).limit(limitCount);
    const findRunSheet = await getRunSheetLookup(req.user.tenantId);
    const enrichedShipments = shipments.map((ship) => {
      const obj = ship.toObject();
      const matchedRs = findRunSheet(ship);
      obj.vendorDetails = matchedRs
        ? {
            vendorName: matchedRs.transport || '',
            vehicleOwnership: matchedRs.vehicleOwnershipType || '',
            driverType: matchedRs.driverType || '',
            parentVehicleNumber: matchedRs.parentVehicleNumber || '',
            freight: Number(matchedRs.freight || 0),
            dcmCharges: Number(matchedRs.dcmCharges || 0),
            tollAmt: Number(matchedRs.tollAmt || 0),
            totalAmt: Number(matchedRs.totalAmt || 0)
          }
        : null;
      return obj;
    });
    res.status(200).json({ shipments: enrichedShipments });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching shipments' });
  }
};

exports.exportShipments = async (req, res) => {
  try {
    const { timeRange } = req.query;
    const query = buildShipmentQuery(req);
    const shipments = await ShipmentLedger.find(query).sort({ 'metadata.createdAt': -1 }).limit(500);
    const findRunSheet = await getRunSheetLookup(req.user.tenantId);

    const workbook = new exceljs.Workbook();
    workbook.creator = 'TransitNode ERP';
    workbook.created = new Date();

    const sheet = workbook.addWorksheet('MIS Report');
    sheet.columns = [
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Time', key: 'time', width: 15 },
      { header: 'LR Number', key: 'trackingNumber', width: 20 },
      { header: 'Status', key: 'status', width: 16 },
      { header: 'Sender Company', key: 'senderCompany', width: 26 },
      { header: 'Sender Name', key: 'senderName', width: 22 },
      { header: 'Sender Phone', key: 'senderPhone', width: 16 },
      { header: 'Receiver Name', key: 'receiverName', width: 24 },
      { header: 'Receiver Phone', key: 'receiverPhone', width: 16 },
      { header: 'Origin', key: 'origin', width: 18 },
      { header: 'Destination', key: 'destination', width: 20 },
      { header: 'Vehicle Number', key: 'vehicleNumber', width: 18 },
      { header: 'Parent Vehicle No', key: 'parentVehicleNumber', width: 18 },
      { header: 'Vehicle Type', key: 'vehicleType', width: 18 },
      { header: 'Driver Name', key: 'driverName', width: 20 },
      { header: 'Driver Phone', key: 'driverPhone', width: 16 },
      { header: 'Vendor Name', key: 'vendorName', width: 22 },
      { header: 'Vehicle Ownership', key: 'vehicleOwnership', width: 18 },
      { header: 'Driver Type', key: 'driverType', width: 16 },
      { header: 'Vendor Freight (INR)', key: 'vendorFreight', width: 20 },
      { header: 'Vendor DCM Charges (INR)', key: 'vendorDcm', width: 22 },
      { header: 'Vendor Toll Amt (INR)', key: 'vendorToll', width: 20 },
      { header: 'Vendor Total Amt (INR)', key: 'vendorTotal', width: 20 },
      { header: 'Commodity Description', key: 'commodityType', width: 24 },
      { header: 'Base Rate (INR)', key: 'baseRate', width: 16 },
      { header: 'POD', key: 'podCollected', width: 10 },
      { header: 'POD Collected At', key: 'podCollectedAt', width: 20 },
      { header: 'POD Collected By', key: 'podCollectedBy', width: 22 },
      { header: 'POD Remarks', key: 'podRemarks', width: 26 }
    ];

    const headerRow = sheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF1E293B' }
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
    headerRow.height = 22;

    shipments.forEach((ship) => {
      const createdAt = ship.metadata?.createdAt ? new Date(ship.metadata.createdAt) : null;
      const dateStr = createdAt
        ? createdAt.toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })
        : '';
      const timeStr = createdAt
        ? createdAt.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase()
        : '';

      const matchedRs = findRunSheet(ship);

      const podStatusVal = ship.podStatus || 'PENDING';
      const isPodCollected = podStatusVal === 'COLLECTED' || podStatusVal === 'VERIFIED';
      const podCollectedAtStr = ship.podCollectedAt
        ? `${new Date(ship.podCollectedAt).toLocaleDateString('en-IN', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'Asia/Kolkata' })} ${new Date(ship.podCollectedAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata' }).toUpperCase()}`
        : 'N/A';

      const row = sheet.addRow({
        date: dateStr,
        time: timeStr,
        trackingNumber: ship.trackingNumber || '',
        status: ship.status || '',
        senderCompany: ship.logistics?.sender?.company || '',
        senderName: ship.logistics?.sender?.name || '',
        senderPhone: String(ship.logistics?.sender?.phone || ''),
        receiverName: ship.logistics?.receiver?.name || '',
        receiverPhone: String(ship.logistics?.receiver?.phone || ''),
        origin: ship.logistics?.transport?.origin || '',
        destination: ship.logistics?.transport?.destination || '',
        vehicleNumber: ship.logistics?.transport?.vehicleNumber || '',
        parentVehicleNumber: ship.logistics?.transport?.parentVehicleNumber || matchedRs?.parentVehicleNumber || 'N/A',
        vehicleType: ship.logistics?.transport?.vehicleType || '',
        driverName: ship.logistics?.transport?.driverName || '',
        driverPhone: String(ship.logistics?.transport?.driverPhone || ''),
        vendorName: matchedRs?.transport || 'N/A',
        vehicleOwnership: matchedRs?.vehicleOwnershipType || 'N/A',
        driverType: matchedRs?.driverType || 'N/A',
        vendorFreight: matchedRs ? Number(matchedRs.freight || 0) : 'N/A',
        vendorDcm: matchedRs ? Number(matchedRs.dcmCharges || 0) : 'N/A',
        vendorToll: matchedRs ? Number(matchedRs.tollAmt || 0) : 'N/A',
        vendorTotal: matchedRs ? Number(matchedRs.totalAmt || 0) : 'N/A',
        commodityType: ship.logistics?.transport?.commodityType || '',
        baseRate: Number(ship.accounting?.baseRateApplied || 0),
        podCollected: isPodCollected ? 'Yes' : 'No',
        podCollectedAt: podCollectedAtStr,
        podCollectedBy: ship.podCollectedBy || 'N/A',
        podRemarks: ship.podRemarks || 'N/A'
      });

      row.getCell('date').numFmt = '@';
      row.getCell('time').numFmt = '@';
      row.getCell('senderPhone').numFmt = '@';
      row.getCell('receiverPhone').numFmt = '@';
      row.getCell('driverPhone').numFmt = '@';
      row.getCell('podCollectedAt').numFmt = '@';
      row.getCell('baseRate').numFmt = '#,##0.00';
      row.getCell('baseRate').alignment = { horizontal: 'right' };
      ['vendorFreight', 'vendorDcm', 'vendorToll', 'vendorTotal'].forEach((key) => {
        if (matchedRs) {
          row.getCell(key).numFmt = '#,##0.00';
          row.getCell(key).alignment = { horizontal: 'right' };
        }
      });
    });

    const safeFilterLabel = String(timeRange || 'all').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'all';
    const fileDate = new Date().toISOString().split('T')[0];
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="mis_report_${safeFilterLabel}_${fileDate}.xlsx"`);

    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    console.error('Error exporting shipments:', error);
    res.status(500).json({ message: 'Server error exporting shipments' });
  }
};

exports.getShipment = async (req, res) => {
  try {
    const { trackingId } = req.params;
    // Public endpoint: trackingNumber or publicTrackingToken is globally unique, no tenantId required
    const shipment = await ShipmentLedger.findOne({
      $or: [
        { trackingNumber: trackingId },
        { publicTrackingToken: trackingId }
      ]
    });
    
    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }
    
    res.status(200).json({ shipment });
  } catch (error) {
    console.error(error);
    res.status(500).json({ message: 'Server error fetching shipment details' });
  }
};

exports.getStats = async (req, res) => {
  try {
    const activeShipments = await ShipmentLedger.countDocuments({ status: { $ne: 'DELIVERED' }, tenantId: req.user.tenantId, companyId: req.workspaceId });
    const pendingInvoices = await ShipmentLedger.countDocuments({ 'accounting.paymentStatus': 'PENDING', tenantId: req.user.tenantId, companyId: req.workspaceId });
    
    res.status(200).json({ activeShipments, pendingInvoices });
  } catch (error) {
    console.error('Error fetching stats:', error);
    res.status(500).json({ message: 'Server error fetching statistics' });
  }
};

exports.getPendingInvoices = async (req, res) => {
  try {
    const invoices = await ShipmentLedger.find({ 
      'accounting.invoiceGeneratedAt': { $exists: false }, 
      tenantId: req.user.tenantId, 
      companyId: req.workspaceId 
    }).sort({ 'metadata.createdAt': -1 });
    res.status(200).json({ invoices });
  } catch (error) {
    console.error('Error fetching pending invoices:', error);
    res.status(500).json({ message: 'Server error fetching invoices' });
  }
};

exports.processPayment = async (req, res) => {
  try {
    const { trackingId } = req.params;
    const { gstPercentage } = req.body;
    
    const shipment = await ShipmentLedger.findOne({ trackingNumber: trackingId, tenantId: req.user.tenantId, companyId: req.workspaceId });
    if (!shipment) return res.status(404).json({ message: 'Shipment not found' });
    if (shipment.accounting.paymentStatus === 'PAID') {
      return res.status(400).json({ message: 'Shipment is already paid' });
    }
    
    const subtotal = shipment.accounting.subtotal || 0;
    const gstAmount = subtotal * (gstPercentage / 100);
    const grandTotal = subtotal + gstAmount;
    
    shipment.accounting.accountantId = req.user?.id;
    shipment.accounting.tax = { gstPercentage, gstAmount };
    shipment.accounting.grandTotal = grandTotal;
    shipment.accounting.paymentStatus = 'PAID';
    shipment.accounting.invoiceGeneratedAt = new Date();
    shipment.status = 'READY_FOR_DISPATCH';
    
    await shipment.save();
    
    res.status(200).json({ message: 'Payment processed successfully', shipment });
  } catch (error) {
    console.error('Error processing payment:', error);
    res.status(500).json({ message: 'Server error processing payment' });
  }
};

exports.uploadLrCopy = async (req, res) => {
  try {
    const { trackingId } = req.params;
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    const shipment = await ShipmentLedger.findOne({ 
      trackingNumber: trackingId, 
      tenantId: req.user.tenantId 
    });

    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }

    shipment.lrCopyUrl = `/uploads/${req.file.filename}`;
    
    // Automatically transition to DELIVERED if it was in transit or arrived
    if (['IN_TRANSIT', 'ARRIVED'].includes(shipment.status)) {
      shipment.status = 'DELIVERED';
      shipment.metadata.closedAt = new Date();
      
      // Also release/free driver and vehicle back to AVAILABLE/YARD
      if (shipment.logistics?.transport?.driverPhone) {
        const Driver = require('../models/NoSQL/Driver');
        await Driver.findOneAndUpdate(
          { phone: shipment.logistics.transport.driverPhone }, 
          { status: 'AVAILABLE' }
        );
      }
      if (shipment.logistics?.transport?.vehicleNumber) {
        const Device = require('../models/NoSQL/Device');
        await Device.findOneAndUpdate(
          { vehicleRegistration: shipment.logistics.transport.vehicleNumber.toUpperCase() }, 
          { status: 'YARD' }
        );
      }
    }

    await shipment.save();
    res.status(200).json({ message: 'Lorry Receipt uploaded successfully', shipment });
  } catch (error) {
    console.error('Error uploading LR copy:', error);
    res.status(500).json({ message: 'Server error uploading LR copy' });
  }
};

exports.logException = async (req, res) => {
  try {
    const { trackingId } = req.params;
    const { issueType, description } = req.body;

    const shipment = await ShipmentLedger.findOne({ 
      trackingNumber: trackingId, 
      tenantId: req.user.tenantId 
    });

    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }

    shipment.exceptions.push({
      issueType,
      description,
      reportedAt: new Date(),
      status: 'OPEN'
    });

    await shipment.save();
    res.status(200).json({ message: 'Exception logged successfully', shipment });
  } catch (error) {
    console.error('Error logging exception:', error);
    res.status(500).json({ message: 'Server error logging exception' });
  }
};

exports.resolveException = async (req, res) => {
  try {
    const { trackingId, exceptionId } = req.params;

    const shipment = await ShipmentLedger.findOne({ 
      trackingNumber: trackingId, 
      tenantId: req.user.tenantId 
    });

    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }

    const exception = shipment.exceptions.id(exceptionId);
    if (!exception) {
      return res.status(404).json({ message: 'Exception not found' });
    }

    exception.status = 'RESOLVED';
    await shipment.save();

    res.status(200).json({ message: 'Exception resolved successfully', shipment });
  } catch (error) {
    console.error('Error resolving exception:', error);
    res.status(500).json({ message: 'Server error resolving exception' });
  }
};

exports.generateLrCopyOnline = async (req, res) => {
  try {
    const { trackingId } = req.params;

    const shipment = await ShipmentLedger.findOne({ 
      trackingNumber: trackingId, 
      tenantId: req.user.tenantId 
    });

    if (!shipment) {
      return res.status(404).json({ message: 'Shipment not found' });
    }

    shipment.lrCopyUrl = 'ONLINE';
    
    // Automatically transition to DELIVERED if it was in transit or arrived
    if (['IN_TRANSIT', 'ARRIVED'].includes(shipment.status)) {
      shipment.status = 'DELIVERED';
      shipment.metadata.closedAt = new Date();
      
      // Also release/free driver and vehicle back to AVAILABLE/YARD
      if (shipment.logistics?.transport?.driverPhone) {
        const Driver = require('../models/NoSQL/Driver');
        await Driver.findOneAndUpdate(
          { phone: shipment.logistics.transport.driverPhone }, 
          { status: 'AVAILABLE' }
        );
      }
      if (shipment.logistics?.transport?.vehicleNumber) {
        const Device = require('../models/NoSQL/Device');
        await Device.findOneAndUpdate(
          { vehicleRegistration: shipment.logistics.transport.vehicleNumber.toUpperCase() }, 
          { status: 'YARD' }
        );
      }
    }

    await shipment.save();
    res.status(200).json({ message: 'Online Lorry Receipt generated successfully', shipment });
  } catch (error) {
    console.error('Error generating online LR copy:', error);
    res.status(500).json({ message: 'Server error generating online LR copy' });
  }
};

const resolveActorName = async (reqUser) => {
  const userId = reqUser?.userId || reqUser?.id;
  if (!userId) return 'Operator';
  try {
    const actor = await User.findById(userId).select('name email username').lean();
    return actor?.name || actor?.email || actor?.username || String(userId);
  } catch {
    return String(userId);
  }
};

// PATCH /api/shipments/:trackingId/pod
exports.updatePodStatus = async (req, res) => {
  try {
    const { trackingId } = req.params;
    const { collected, remarks } = req.body;

    if (typeof collected !== 'boolean') {
      return res.status(400).json({ message: 'Field "collected" must be a boolean (true for Yes, false for No).' });
    }

    const query = { trackingNumber: trackingId, tenantId: req.user.tenantId };
    if (req.workspaceId) {
      query.companyId = req.workspaceId;
    }

    const shipment = await ShipmentLedger.findOne(query);
    if (!shipment) {
      return res.status(404).json({ message: 'Shipment / LR not found' });
    }

    if (collected) {
      const actorName = await resolveActorName(req.user);
      if (shipment.podStatus !== 'VERIFIED') {
        shipment.podStatus = 'COLLECTED';
      }
      if (!shipment.podCollectedAt) {
        shipment.podCollectedAt = new Date();
      }
      shipment.podCollectedBy = actorName;
    } else {
      shipment.podStatus = 'PENDING';
      shipment.podCollectedAt = null;
      shipment.podCollectedBy = '';
    }

    if (remarks !== undefined) {
      if (typeof remarks !== 'string') {
        return res.status(400).json({ message: 'Field "remarks" must be a string.' });
      }
      shipment.podRemarks = remarks.trim().slice(0, 500);
    }

    await shipment.save();
    res.status(200).json({
      message: `POD marked as ${collected ? 'Yes (Collected)' : 'No (Pending)'}`,
      shipment
    });
  } catch (error) {
    console.error('Error updating POD status:', error);
    res.status(500).json({ message: 'Server error updating POD status' });
  }
};

// PATCH /api/shipments/pod/bulk
exports.bulkUpdatePodStatus = async (req, res) => {
  try {
    const { trackingNumbers, collected, remarks } = req.body;

    if (!Array.isArray(trackingNumbers) || trackingNumbers.length === 0) {
      return res.status(400).json({ message: 'Provide a non-empty array of trackingNumbers.' });
    }
    if (typeof collected !== 'boolean') {
      return res.status(400).json({ message: 'Field "collected" must be a boolean (true for Yes, false for No).' });
    }

    const cleanNumbers = Array.from(
      new Set(
        trackingNumbers
          .map((t) => String(t || '').trim())
          .filter(Boolean)
      )
    ).slice(0, 500);

    if (cleanNumbers.length === 0) {
      return res.status(400).json({ message: 'No valid LR / tracking numbers provided.' });
    }

    const filter = {
      trackingNumber: { $in: cleanNumbers },
      tenantId: req.user.tenantId
    };
    if (req.workspaceId) {
      filter.companyId = req.workspaceId;
    }

    const updateFields = { 'metadata.updatedAt': new Date() };
    if (collected) {
      const actorName = await resolveActorName(req.user);
      filter.podStatus = { $nin: ['VERIFIED', 'COLLECTED'] };
      updateFields.podStatus = 'COLLECTED';
      updateFields.podCollectedAt = new Date();
      updateFields.podCollectedBy = actorName;
    } else {
      updateFields.podStatus = 'PENDING';
      updateFields.podCollectedAt = null;
      updateFields.podCollectedBy = '';
    }

    if (remarks !== undefined) {
      if (typeof remarks !== 'string') {
        return res.status(400).json({ message: 'Field "remarks" must be a string.' });
      }
      updateFields.podRemarks = remarks.trim().slice(0, 500);
    }

    const result = await ShipmentLedger.updateMany(filter, { $set: updateFields });
    res.status(200).json({
      message: `Updated ${result.modifiedCount} LR(s) to POD ${collected ? 'Yes' : 'No'}`,
      matchedCount: result.matchedCount,
      modifiedCount: result.modifiedCount,
      collected
    });
  } catch (error) {
    console.error('Error bulk updating POD status:', error);
    res.status(500).json({ message: 'Server error updating POD statuses' });
  }
};

