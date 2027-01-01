export type GrowthCity = {
  slug: string;
  name: string;
  state: string;
  hubs: string[];
  marketNote: string;
};

export type GrowthIndustry = {
  slug: string;
  name: string;
  singular: string;
  categoryQuery: string;
  typicalRetainerInr: string;
  auditAngles: string[];
  samplePitch: (cityName: string) => string;
  faqs: Array<{ question: string; answer: string }>;
};

export type SolutionPageSpec = {
  slug: string;
  title: string;
  metaTitle: string;
  metaDescription: string;
  kicker: string;
  headline: string;
  intro: string;
  highlights: Array<{ title: string; body: string }>;
  faqs: Array<{ question: string; answer: string }>;
  ctaLabel: string;
  ctaHref: string;
};

export const GROWTH_CITIES: GrowthCity[] = [
  {
    slug: "delhi-ncr",
    name: "Delhi NCR",
    state: "Delhi · Gurugram · Noida",
    hubs: ["Connaught Place", "South Delhi", "Gurugram Cyber City", "Noida Sector 18", "Dwarka"],
    marketNote: "High-volume commercial corridors spanning Delhi, Gurugram, Noida, and Ghaziabad with dense SME competition on Google Maps.",
  },
  {
    slug: "mumbai",
    name: "Mumbai",
    state: "Maharashtra",
    hubs: ["Andheri West", "Bandra & BKC", "Lower Parel", "Powai", "Thane & Navi Mumbai"],
    marketNote: "India's largest commercial hub where local service businesses actively invest in Google Maps ranking, WhatsApp automation, and websites.",
  },
  {
    slug: "bengaluru",
    name: "Bengaluru",
    state: "Karnataka",
    hubs: ["Indiranagar", "Koramangala", "HSR Layout", "Whitefield", "Jayanagar"],
    marketNote: "High digital adoption across local clinics, D2C studios, salons, and fitness chains seeking faster WhatsApp & CRM booking flows.",
  },
  {
    slug: "hyderabad",
    name: "Hyderabad",
    state: "Telangana",
    hubs: ["Banjara Hills", "Jubilee Hills", "HITEC City", "Madhapur", "Gachibowli"],
    marketNote: "Fast-growing tech and healthcare corridors with high demand for local SEO, Google Maps visibility, and website modernization.",
  },
  {
    slug: "pune",
    name: "Pune",
    state: "Maharashtra",
    hubs: ["Koregaon Park", "Baner", "Hinjewadi", "Kothrud", "Viman Nagar"],
    marketNote: "Strong student, IT, and residential neighborhoods driving steady retainers for clinics, coaching centers, realtors, and home services.",
  },
  {
    slug: "chennai",
    name: "Chennai",
    state: "Tamil Nadu",
    hubs: ["Anna Nagar", "T. Nagar", "Adyar", "Velachery", "OMR Corridor"],
    marketNote: "Established healthcare, education, and B2B hubs where phone-verified outreach and localized websites convert reliably.",
  },
  {
    slug: "ahmedabad",
    name: "Ahmedabad",
    state: "Gujarat",
    hubs: ["SG Highway", "Prahlad Nagar", "Navrangpura", "Satellite", "Sindhu Bhavan Road"],
    marketNote: "Entrepreneurial SME and B2B services ecosystem responsive to clear ROI-driven WhatsApp and audit-first pitches.",
  },
  {
    slug: "jaipur",
    name: "Jaipur",
    state: "Rajasthan",
    hubs: ["C-Scheme", "Malviya Nagar", "Vaishali Nagar", "MI Road", "Mansarovar"],
    marketNote: "Booming hospitality, retail, dental, and real estate market where agencies close recurring digital retainers quickly.",
  },
  {
    slug: "kolkata",
    name: "Kolkata",
    state: "West Bengal",
    hubs: ["Park Street", "Salt Lake Sector V", "Ballygunge", "New Town", "Alipore"],
    marketNote: "Dense neighborhood service businesses in East India with many listings still missing fast mobile landing pages.",
  },
  {
    slug: "chandigarh",
    name: "Chandigarh Tricity",
    state: "Chandigarh · Mohali · Panchkula",
    hubs: ["Sector 17", "Sector 35", "Mohali Phase 7", "Zirakpur", "Panchkula Sector 11"],
    marketNote: "Affluent tricity market covering Chandigarh, Mohali, and Panchkula with strong retainer potential across clinics and real estate.",
  },
  {
    slug: "surat",
    name: "Surat",
    state: "Gujarat",
    hubs: ["Vesu", "Adajan", "Piplod", "Varachha", "Ring Road"],
    marketNote: "Fast-scaling textile, diamond, retail, and clinic hub where local business owners adopt WhatsApp funnels and web storefronts rapidly.",
  },
  {
    slug: "indore",
    name: "Indore",
    state: "Madhya Pradesh",
    hubs: ["Vijay Nagar", "Palasia", "AB Road", "Bhawarkuan", "Rajwada"],
    marketNote: "Central India's cleanest education, healthcare, and SME commercial hub with strong agency retainer conversion.",
  },
  {
    slug: "lucknow",
    name: "Lucknow",
    state: "Uttar Pradesh",
    hubs: ["Gomti Nagar", "Hazratganj", "Aliganj", "Indira Nagar", "Alambagh"],
    marketNote: "Rapidly digitalizing North Indian metro spanning clinics, coaching academies, hospitality, and real estate developers.",
  },
  {
    slug: "kochi",
    name: "Kochi",
    state: "Kerala",
    hubs: ["Edappally", "Kakkanad Infopark", "MG Road", "Panampilly Nagar", "Vyttila"],
    marketNote: "Coastal commercial & IT gateway across Ernakulam with strong demand from hospitality, healthcare, and home service brands.",
  },
  {
    slug: "nagpur",
    name: "Nagpur",
    state: "Maharashtra",
    hubs: ["Dharampeth", "Sitabuldi", "Civil Lines", "Manish Nagar", "MIHAN"],
    marketNote: "Central India logistics, healthcare, and education hub where low ad competition rewards crisp Google Maps outreach.",
  },
];

export const GROWTH_INDUSTRIES: GrowthIndustry[] = [
  {
    slug: "dentists",
    name: "Dental Clinics & Dentists",
    singular: "Dental Clinic",
    categoryQuery: "Dentist",
    typicalRetainerInr: "₹15,000 – ₹40,000 / mo",
    auditAngles: [
      "Clinics listed on Google Maps with no dedicated appointment-booking website",
      "Practices running without instant WhatsApp chat links or SSL security",
      "Clinics with strong 4.5★+ reviews losing patients to weak mobile landing speed",
    ],
    samplePitch: (city) =>
      `Hi Doctor / Team, I noticed your dental clinic in ${city} has great patient reviews on Google Maps, yet patients clicking for implants or braces don't get an instant WhatsApp booking flow. We built a 1-page preview that turns Google Maps searches into direct WhatsApp appointments—can I share the 30-second audit link?`,
    faqs: [
      {
        question: "What contact details are unlocked for dental clinics?",
        answer: "LeadGlut unlocks verified business phone numbers, website URLs, rating counts, category/locality metadata, and digital-presence audit scores for ₹1 per qualified clinic.",
      },
      {
        question: "How do agencies pitch dental clinics using LeadGlut?",
        answer: "Filter dental clinics without a modern website, run LeadGlut's instant Website Audit link, and send the score via WhatsApp Web or SMS directly from Saved Leads.",
      },
    ],
  },
  {
    slug: "real-estate",
    name: "Real Estate Agents & Developers",
    singular: "Real Estate Business",
    categoryQuery: "Real Estate Agency",
    typicalRetainerInr: "₹25,000 – ₹75,000 / mo",
    auditAngles: [
      "Brokers relying purely on portals without dedicated property lead-capture pages",
      "Missing WhatsApp catalog & instant follow-up automation for buyer enquiries",
      "Outdated brochures lacking mobile speed and Google Business Profile CTAs",
    ],
    samplePitch: (city) =>
      `Hello! Saw your real estate listings in ${city}. Most brokers we work with in ${city} lose 40%+ of mobile inquiries when buyers land on slow links instead of automated WhatsApp property alerts. Would you like a quick look at a high-converting site-visit funnel we prepared for your area?`,
    faqs: [
      {
        question: "Can I segment commercial vs residential realtors?",
        answer: "Yes. Search specific subcategories like property dealers, commercial real estate, or builders across targeted neighborhoods for ₹1 per unlocked lead.",
      },
      {
        question: "Can telecallers follow up inside the same CRM?",
        answer: "Yes. Workspace owners can assign qualified property leads to telecaller seats with due follow-up reminders and DND opt-out controls.",
      },
    ],
  },
  {
    slug: "restaurants",
    name: "Restaurants, Cafes & Cloud Kitchens",
    singular: "Restaurant & Cafe",
    categoryQuery: "Restaurant",
    typicalRetainerInr: "₹12,000 – ₹35,000 / mo",
    auditAngles: [
      "High-rated dining spots paying heavy aggregator commissions with zero direct WhatsApp table/order capture",
      "Missing Google Maps menu links, QR table booking, or local Instagram reel funnels",
      "Broken or slow mobile menu PDFs hurting walk-in discovery",
    ],
    samplePitch: (city) =>
      `Hey team! Loved seeing your reviews in ${city}. Many local restaurants in ${city} save ₹20k–₹50k/month in aggregator fees by routing repeat diners straight to direct WhatsApp ordering and table booking from Google Maps. Happy to show you a 2-minute mockup if helpful!`,
    faqs: [
      {
        question: "How much does a list of 100 local restaurants cost?",
        answer: "Unlocking 100 qualified restaurants costs exactly ₹100 under Pay-As-You-Go pricing—no monthly subscription lock-in.",
      },
      {
        question: "Does LeadGlut filter outlets without websites?",
        answer: "Yes. Use the No Website filter inside Saved Leads to isolate restaurants and cafes ready for direct-order web builds or QR menus.",
      },
    ],
  },
  {
    slug: "salons-spas",
    name: "Salons, Spas & Beauty Clinics",
    singular: "Salon & Spa",
    categoryQuery: "Beauty Salon",
    typicalRetainerInr: "₹12,000 – ₹30,000 / mo",
    auditAngles: [
      "Neighborhood salons with zero Instagram-to-WhatsApp appointment links",
      "Missing bridal/grooming service showcase landing pages and Meta ad funnels",
      "No automated repeat-visit SMS/WhatsApp reminders for existing clients",
    ],
    samplePitch: (city) =>
      `Hi! Noticed your salon's rating around ${city}. We help salons turn local searches and Instagram visits into confirmed WhatsApp bookings—without discounts eating your margin. Mind if I send a 3-point local audit for your ${city} outlet?`,
    faqs: [
      {
        question: "Can I reach salons on both WhatsApp and Instagram?",
        answer: "Yes. LeadGlut surfaces Instagram handles when available alongside phone numbers so you can coordinate WhatsApp, SMS, and Instagram outreach.",
      },
      {
        question: "Are duplicate businesses charged twice?",
        answer: "No. Already unlocked businesses in your workspace are deduplicated cleanly so you do not repay ₹1 for the same contact.",
      },
    ],
  },
  {
    slug: "gyms-fitness",
    name: "Gyms, Yoga & Fitness Studios",
    singular: "Fitness Studio",
    categoryQuery: "Gym Fitness Center",
    typicalRetainerInr: "₹15,000 – ₹35,000 / mo",
    auditAngles: [
      "Gyms missing free-trial lead forms and automated WhatsApp tour booking",
      "Weak local Google Maps optimization compared to nearby franchise chains",
      "No automated membership renewal or transformation inquiry funnel",
    ],
    samplePitch: (city) =>
      `Hey Coach / Team in ${city}! Your Google reviews stand out locally, but prospective members don't see an instant 1-tap free trial booking on your link. Can I send a sample membership-funnel audit built specifically for ${city} gyms?`,
    faqs: [
      {
        question: "What digital marketing services convert best for gyms?",
        answer: "Free-pass landing pages, Meta lead ads connected to instant WhatsApp auto-replies, and Google Business Profile review velocity convert reliably.",
      },
      {
        question: "How quickly can I export unlocked gym leads?",
        answer: "Export saved leads to CSV or stream them live to Google Sheets via LeadGlut webhooks anytime.",
      },
    ],
  },
  {
    slug: "clinics-healthcare",
    name: "Medical Clinics, Skin & Ortho Centers",
    singular: "Specialty Clinic",
    categoryQuery: "Medical Clinic",
    typicalRetainerInr: "₹20,000 – ₹50,000 / mo",
    auditAngles: [
      "Dermatology, physiotherapy, and diagnostic clinics lacking mobile-first doctor profile pages",
      "Missing WhatsApp consultation pre-screening and Maps location schema",
      "Slow or insecure HTTP websites failing patient trust checks",
    ],
    samplePitch: (city) =>
      `Hello Doctor / Practice Manager in ${city}, we spotted several technical SEO and mobile booking gaps on your clinic listing that send nearby patients to aggregator directories instead of booking directly with you. May I share a brief audit report?`,
    faqs: [
      {
        question: "Can LeadGlut share ready-made audit links with clinic owners?",
        answer: "Yes. Generate a white-label Website Audit link per saved clinic lead inside LeadGlut and send it over WhatsApp or email in one click.",
      },
      {
        question: "Can I add my clinic outreach templates once?",
        answer: "Yes. Save reusable WhatsApp, SMS, and Email templates with dynamic variables like business name and city.",
      },
    ],
  },
  {
    slug: "coaching-institutes",
    name: "Coaching Institutes & Skill Academies",
    singular: "Coaching Institute",
    categoryQuery: "Coaching Center",
    typicalRetainerInr: "₹18,000 – ₹45,000 / mo",
    auditAngles: [
      "Tuition & competitive exam centers missing demo-class lead capture funnels",
      "High ad spend sending students to unoptimized WhatsApp numbers instead of trackable forms",
      "Missing city-specific SEO course landing pages and fee inquiry chatbots",
    ],
    samplePitch: (city) =>
      `Hi Team at ${city}! Admissions season brings huge local search volume, yet many coaching centers lose student inquiries because demo registration isn't automated on WhatsApp. Would you like a quick demo-funnel audit for your courses?`,
    faqs: [
      {
        question: "Do coaching leads include phone and website status?",
        answer: "Yes. Each unlocked coaching institute shows phone availability, website URL/missing-site status, locality, and ratings.",
      },
      {
        question: "Can we also manage student admissions outreach with a team?",
        answer: "Yes. Upgrade seats transparently and track every prospect stage from New Lead to Won inside the CRM.",
      },
    ],
  },
  {
    slug: "interior-designers",
    name: "Interior Designers & Architecture Studios",
    singular: "Design Studio",
    categoryQuery: "Interior Designer",
    typicalRetainerInr: "₹25,000 – ₹60,000 / mo",
    auditAngles: [
      "Boutique studios showcasing only heavy PDFs or scattered Instagram posts without a fast portfolio site",
      "Missing project estimate calculators that qualify 2BHK/3BHK homeowners before consultation calls",
      "Under-optimized Google Maps keywords for luxury modular kitchens & turnkey interiors",
    ],
    samplePitch: (city) =>
      `Hello! Your design work in ${city} looks sharp—noticing you don't yet have a dedicated portfolio & cost-estimator flow catching high-budget homeowners searching Google in ${city}. Happy to send over a 60-second teardown if useful!`,
    faqs: [
      {
        question: "Why do interior studios respond well to website audits?",
        answer: "Because interior work is high-ticket (₹5L+ projects) and visual trust on mobile directly determines consultation requests.",
      },
      {
        question: "What does it cost to prospect 50 studios in a city?",
        answer: "Just ₹50 for 50 verified leads on Pay-As-You-Go, plus you can create interactive proposal quote links right inside LeadGlut.",
      },
    ],
  },
  {
    slug: "home-services",
    name: "Home Services, AC Repair & Solar Installers",
    singular: "Home Service Provider",
    categoryQuery: "Home Services Repair",
    typicalRetainerInr: "₹12,000 – ₹30,000 / mo",
    auditAngles: [
      "High-intent emergency services relying solely on listings with no instant call/WhatsApp landing page",
      "Missing Google Local SEO service-area pages for surrounding pin codes",
      "Zero automated review collection or repeat annual maintenance SMS campaigns",
    ],
    samplePitch: (city) =>
      `Hi Team in ${city}! People search daily for urgent home & solar services nearby, and having a fast 1-tap WhatsApp/call landing page captures high-margin calls without middleman commissions. Can I share a quick website improvement checklist?`,
    faqs: [
      {
        question: "Can I send SMS if a contractor rarely answers WhatsApp?",
        answer: "Yes. LeadGlut integrates Google Messages SIM SMS alongside WhatsApp Web and Email so you reach business owners on the channel they answer fastest.",
      },
      {
        question: "Is there a minimum monthly fee?",
        answer: "No. Pay-As-You-Go charges ₹0/month and ₹1 per unlocked lead.",
      },
    ],
  },
  {
    slug: "ca-legal-firms",
    name: "CA, Tax Consultants & Law Firms",
    singular: "CA & Advisory Firm",
    categoryQuery: "Chartered Accountant",
    typicalRetainerInr: "₹15,000 – ₹40,000 / mo",
    auditAngles: [
      "Established GST, ROC, and tax consultants operating with dated non-SSL websites or zero web presence",
      "Missing founder-trust pages, compliance checklists, and consultation booking calendars",
      "No organic Google presence for startup incorporation or audit queries in local business districts",
    ],
    samplePitch: (city) =>
      `Hello Sir / Ma'am, noticed your practice around ${city} has strong Google credibility, though your web link currently lacks SSL/mobile booking for startups searching GST & company registration. May I send a short, compliant improvement note?`,
    faqs: [
      {
        question: "How should agencies pitch professional CA and legal firms?",
        answer: "Lead with professionalism—highlight SSL security, mobile speed, clean service clarity, and appointment scheduling rather than aggressive promo copy.",
      },
      {
        question: "Does LeadGlut support DND / opt-out tracking?",
        answer: "Yes. Opted-out numbers are automatically tagged DND so your team respects recipient preferences across WhatsApp, SMS, and Email.",
      },
    ],
  },
  {
    slug: "wedding-planners",
    name: "Wedding Planners, Photographers & Caterers",
    singular: "Wedding & Event Vendor",
    categoryQuery: "Wedding Planner",
    typicalRetainerInr: "₹25,000 – ₹70,000 / mo",
    auditAngles: [
      "Seasonal studios relying only on portals without high-ticket portfolio landing pages",
      "Missing WhatsApp package brochure automation and gallery lookbooks",
      "No Google Ads or local Maps keyword targeting for destination and banquet weddings",
    ],
    samplePitch: (city) =>
      `Namaste! Saw your stunning wedding work in ${city}. During peak wedding dates, couples judge quality in 10 seconds—yet many top planners in ${city} miss a fast WhatsApp quotation & portfolio page outside Instagram. Can I share a quick growth audit?`,
    faqs: [
      {
        question: "Which wedding businesses convert best for agency retainers?",
        answer: "Candid photographers, turnkey decor planners, bridal makeup studios, and banquet halls with strong 4.5★+ reviews respond fast to portfolio & Meta ad offers.",
      },
      {
        question: "What does LeadGlut cost per event vendor lead?",
        answer: "Just ₹1 per qualified business lead unlocked—recharge anytime via Razorpay UPI.",
      },
    ],
  },
  {
    slug: "packers-movers",
    name: "Packers, Movers & Relocation Companies",
    singular: "Relocation Provider",
    categoryQuery: "Packers and Movers",
    typicalRetainerInr: "₹15,000 – ₹40,000 / mo",
    auditAngles: [
      "Active shifting firms paying high aggregator lead-sharing commissions instead of direct website calls",
      "Missing GST/registration trust badges and instant route-quote forms",
      "Weak local corridor SEO pages for inter-city relocation queries",
    ],
    samplePitch: (city) =>
      `Hello team in ${city}! Noticed shifting companies around ${city} pay heavy commission per shared inquiry when a dedicated Google Maps + WhatsApp instant quote landing page brings exclusive direct bookings. Want a 3-point breakdown?`,
    faqs: [
      {
        question: "Can I pitch packers & movers via SIM SMS as well as WhatsApp?",
        answer: "Yes. Logistics owners respond quickly to direct SIM SMS and WhatsApp outreach triggered right inside LeadGlut CRM.",
      },
      {
        question: "Can I assign moving-company leads to telecallers?",
        answer: "Yes. Workspace owners can assign Saved Leads to telecallers with strict RBAC role isolation.",
      },
    ],
  },
  {
    slug: "jewellery-boutiques",
    name: "Jewellery Showrooms & Bridal Boutiques",
    singular: "Jewellery Showroom",
    categoryQuery: "Jewellery Store",
    typicalRetainerInr: "₹20,000 – ₹55,000 / mo",
    auditAngles: [
      "Trusted heritage showrooms with zero online catalog preview or WhatsApp video-appointment flow",
      "Missing local search optimization for bridal gold, diamond & silver festive queries",
      "No VIP customer broadcast or festive offer CRM pipeline",
    ],
    samplePitch: (city) =>
      `Namaste! Your jewellery showroom in ${city} has wonderful local trust. Most shoppers now shortlist bridal designs on mobile before stepping inside—would you like to see a quick WhatsApp appointment & festive catalog idea for ${city}?`,
    faqs: [
      {
        question: "Are high-rating retail showrooms easy to filter?",
        answer: "Yes. Review Maps ratings and digital presence gaps before unlocking each contact for ₹1.",
      },
      {
        question: "Can showrooms automate festive follow-ups respectfully?",
        answer: "Yes. LeadGlut includes template scheduling and one-click DND opt-out compliance.",
      },
    ],
  },
  {
    slug: "auto-workshops",
    name: "Auto Detailing, Car Workshops & Showrooms",
    singular: "Auto Service Center",
    categoryQuery: "Car Repair Workshop",
    typicalRetainerInr: "₹15,000 – ₹35,000 / mo",
    auditAngles: [
      "High-margin ceramic coating & multi-brand garages missing pick-up/drop booking pages",
      "Zero automated WhatsApp service reminder or Google review request workflow",
      "Outdated or missing service-cost breakdown on Google Business links",
    ],
    samplePitch: (city) =>
      `Hey Garage / Studio Team in ${city}! Car owners nearby search Google Maps daily for PPF, ceramic coating & servicing—adding a 1-tap WhatsApp pickup booking boosts high-margin bays immediately. Mind if I send a 60-second audit?`,
    faqs: [
      {
        question: "Can agencies filter detailing studios missing a website?",
        answer: "Yes. Isolate local workshops with high ratings and zero website cleanly inside Saved Leads.",
      },
      {
        question: "How fast can we launch an outreach test?",
        answer: "Recharge ₹10 via Razorpay UPI, unlock 10 local workshops, and send personalized WhatsApp/SMS pitches in minutes.",
      },
    ],
  },
  {
    slug: "hotels-resorts",
    name: "Hotels, Boutique Stays & Resorts",
    singular: "Hotel & Hospitality Business",
    categoryQuery: "Hotel Resort",
    typicalRetainerInr: "₹20,000 – ₹60,000 / mo",
    auditAngles: [
      "Properties losing 18–25% OTA commission on every room booking without direct WhatsApp booking links",
      "Slow gallery websites lacking transparent corporate retreat / group package pages",
      "Missing bilingual Google Search & Maps visibility for weekend getaway travelers",
    ],
    samplePitch: (city) =>
      `Hello Hospitality Team in ${city}! Independent hotels in ${city} keep 20% more margin per room when Maps searchers book directly via fast mobile pages + WhatsApp confirmation instead of OTAs. May I share a direct-booking checklist?`,
    faqs: [
      {
        question: "Why do hotels buy direct-booking web & SEO retainers?",
        answer: "Saving OTA commissions on just 3–4 monthly weekend bookings covers the entire digital agency fee.",
      },
      {
        question: "Can teams track hotel decision-makers across stages?",
        answer: "Yes. Use LeadGlut CRM stages, notes, follow-up reminders, and proposal quote links together.",
      },
    ],
  },
];

export const SOLUTION_PAGES: SolutionPageSpec[] = [
  {
    slug: "google-maps-lead-finder-india",
    title: "Google Maps Lead Finder India",
    metaTitle: "Google Maps Lead Finder India — Verified B2B Leads from ₹1",
    metaDescription:
      "Search verified local businesses on Google Maps across Indian cities, filter missing websites, unlock phone & social contacts for ₹1/lead, and export to CRM or Google Sheets.",
    kicker: "Local Business Discovery",
    headline: "Find verified Google Maps business leads across India—for ₹1 per lead.",
    intro:
      "Stop wasting hours copy-pasting spreadsheets. LeadGlut finds active local businesses by city and niche, highlights digital gaps, and unlocks clean contact data on demand.",
    highlights: [
      {
        title: "Filter Missing-Website Prospects",
        body: "Spot high-rated local businesses with no website or outdated mobile pages—ideal for web designers, SEO freelancers, and performance agencies.",
      },
      {
        title: "Transparent ₹1 Pay-Per-Lead Wallet",
        body: "Skip bloated $99/month scrapers. Recharge via Razorpay UPI from ₹1 and unlock only the businesses you want to pitch.",
      },
      {
        title: "Instant Website Audits & CRM Sync",
        body: "Move unlocked leads directly into Saved Leads, generate client-ready Website Audit links, or sync live to Google Sheets via webhooks.",
      },
    ],
    faqs: [
      {
        question: "How accurate are Google Maps leads on LeadGlut?",
        answer: "LeadGlut queries live local business listings and deduplicates entries inside your workspace so you get active numbers, addresses, ratings, and website statuses.",
      },
      {
        question: "Can I export unlocked leads to CSV or Google Sheets?",
        answer: "Yes. Download RFC-safe CSV exports anytime or connect outbound webhooks to Google Sheets, Pabbly Connect, and Zapier.",
      },
    ],
    ctaLabel: "Try Google Maps Lead Finder →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "whatsapp-outreach-crm-india",
    title: "WhatsApp Outreach & Agency CRM",
    metaTitle: "WhatsApp Outreach Automation & CRM for Indian Agencies",
    metaDescription:
      "Link WhatsApp Web via QR code, personalize dynamic outreach templates, track follow-up reminders, and remove branding with ₹1–₹3/mo Growth Plans.",
    kicker: "WhatsApp CRM Automation",
    headline: "Turn verified business leads into WhatsApp conversations from one CRM.",
    intro:
      "Link your WhatsApp Web session securely, send personalized pitches using lead merge fields, enforce DND opt-outs, and track replies alongside CRM stages.",
    highlights: [
      {
        title: "Rate-Limited QR Web Dispatch",
        body: "Connect WhatsApp Web in seconds, preview rendered messages before sending, and queue outreach cleanly with built-in pacing controls.",
      },
      {
        title: "White-Label Option on Growth Plans",
        body: "Start free with Pay-As-You-Go or activate Starter Growth (₹1/mo), Agency Pro (₹2/mo), or Scale Agency (₹3/mo) to remove the 'Powered by LeadGlut' footer.",
      },
      {
        title: "CRM Stages + Follow-Up Reminders",
        body: "Move prospects from Contacted to Interested, schedule due follow-ups, and share proposal quotes with UPI payment buttons.",
      },
    ],
    faqs: [
      {
        question: "Do I need an expensive WhatsApp Business API approval to start?",
        answer: "No. You can link your own WhatsApp Web session via QR code inside LeadGlut Settings -> Integrations to begin outreach immediately.",
      },
      {
        question: "Does LeadGlut protect against texting opted-out contacts?",
        answer: "Yes. Built-in DND / unsubscribe controls mark opted-out leads so queued campaigns skip them automatically.",
      },
    ],
    ctaLabel: "Connect WhatsApp CRM →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "local-businesses-without-website",
    title: "Businesses Without a Website Finder",
    metaTitle: "Find Local Businesses Without a Website in India — Web Design Leads",
    metaDescription:
      "Discover verified local businesses in Mumbai, Delhi NCR, Bengaluru, Pune & across India that have zero website—unlock ready-to-pitch web design leads at ₹1 each.",
    kicker: "Web Design & SEO Leads",
    headline: "Find thriving local businesses that still don’t have a website.",
    intro:
      "The easiest web design & local SEO close is a 4.6★ clinic, salon, or contractor with zero website on Google Maps. LeadGlut surfaces them in seconds.",
    highlights: [
      {
        title: "One-Click 'No Website' Pipeline Filter",
        body: "Filter Saved Leads instantly to isolate verified phone numbers whose Google Maps profiles lack any working domain.",
      },
      {
        title: "Shareable Audit & Proposal Quote Links",
        body: "Generate branded Website Audit scorecards and UPI-ready project quotes per prospect without leaving the dashboard.",
      },
      {
        title: "High-Intent Niches Across 10+ Cities",
        body: "Target dentists, interior designers, CAs, salons, coaching centers, and home services nationwide at ₹1/lead.",
      },
    ],
    faqs: [
      {
        question: "Why do businesses without a website convert faster?",
        answer: "There is zero legacy website migration friction—and showing a quick preview + audit immediately demonstrates tangible value.",
      },
      {
        question: "Can freelancers use LeadGlut without a monthly fee?",
        answer: "Yes. Pay-As-You-Go has ₹0 monthly subscription and lets you recharge from just ₹1 via Razorpay UPI.",
      },
    ],
    ctaLabel: "Find No-Website Leads →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "sim-sms-cold-email-outreach",
    title: "SIM SMS & Email Outreach",
    metaTitle: "Google Messages SIM SMS & Email Outreach CRM for India",
    metaDescription:
      "Reach local B2B decision makers across WhatsApp, Google Messages SIM SMS, and Email templates—all tracked inside LeadGlut's unified CRM.",
    kicker: "Multichannel Outreach",
    headline: "Pair WhatsApp with Google Messages SIM SMS and Email follow-ups.",
    intro:
      "Not every business owner checks WhatsApp first. LeadGlut lets agencies pair Google Messages SIM SMS and custom SMTP/Email templates right inside the same lead pipeline.",
    highlights: [
      {
        title: "Google Messages SIM SMS Integration",
        body: "Pair your Android phone via Google Messages to send direct SMS outreach using your existing SIM plan without costly third-party DLT headaches.",
      },
      {
        title: "Unified Email + Audit Links",
        body: "Send formatted HTML & plain-text cold emails containing personalized business names and live Website Audit links.",
      },
      {
        title: "Unified Outreach History",
        body: "See every WhatsApp, SMS, and Email touchpoint logged automatically on the lead card so teams never double-pitch.",
      },
    ],
    faqs: [
      {
        question: "Does LeadGlut log every channel on the lead timeline?",
        answer: "Yes. WhatsApp, SMS, and Email outreach counts, templates sent, and CRM notes are tracked together per saved lead.",
      },
      {
        question: "Are outbound webhooks triggered on new leads too?",
        answer: "Yes. Configure signed webhook endpoints for Google Sheets, Pabbly Connect, or Zapier in Settings.",
      },
    ],
    ctaLabel: "Start Multichannel Outreach →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "agency-team-telecaller-crm",
    title: "Agency & Telecaller CRM",
    metaTitle: "Agency Team & Telecaller CRM with Role Permissions",
    metaDescription:
      "Invite managers and telecallers with strict RBAC seat controls, assign local leads safely, track due follow-ups, and protect wallet billing access.",
    kicker: "Team Collaboration & RBAC",
    headline: "Assign leads to telecallers cleanly—without exposing your wallet.",
    intro:
      "Built for growing Indian agencies and sales floors. Owners keep control over Razorpay wallet & discovery spend, managers coordinate campaigns, and telecallers only work leads assigned to them.",
    highlights: [
      {
        title: "Strict Owner / Manager / Telecaller RBAC",
        body: "Server-enforced workspace permissions ensure telecallers only view assigned Saved Leads while Owners control billing and invites.",
      },
      {
        title: "Explicit Email + In-App Consent Invites",
        body: "Team invites stay pending until accepted by the recipient—protecting personal workspaces and audit trails.",
      },
      {
        title: "Follow-Up Alerts & Stage Tracking",
        body: "Schedule call-back dates, inspect Overview conversion charts, and stop warm prospects from going cold.",
      },
    ],
    faqs: [
      {
        question: "Can a telecaller access my Razorpay wallet or recharge?",
        answer: "No. Wallet recharge, plan management, and team billing are restricted strictly to Workspace Owners on both UI and server APIs.",
      },
      {
        question: "How many seats can we add?",
        answer: "Starter Growth supports 2 seats (₹1/mo), Agency Pro supports 5 seats (₹2/mo), and Scale Agency supports 15 seats (₹3/mo).",
      },
    ],
    ctaLabel: "Set Up Your Team CRM →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "justdial-google-maps-leads-alternative",
    title: "Justdial Alternative: Live Google Maps B2B Leads",
    metaTitle: "Best Justdial & Static CSV Alternative for B2B Leads India",
    metaDescription:
      "Compare static Indian directories vs LeadGlut live Google Maps discovery, missing-website scoring, and ₹1 pay-per-lead WhatsApp outreach.",
    kicker: "India Comparison",
    headline: "Why agencies switch from stale lead directories to live ₹1 Google Maps leads.",
    intro:
      "Static B2B spreadsheets get resold to hundreds of callers until owners block unknown calls. LeadGlut searches active local businesses dynamically on demand—and spots website gaps before you pay ₹1.",
    highlights: [
      {
        title: "Fresh Intent Over Recycled Lists",
        body: "Filter businesses in exact neighborhoods you want to target right now rather than buying stale annual database dumps.",
      },
      {
        title: "See Digital Gaps Before Pitching",
        body: "Know upfront whether a clinic or showroom lacks a website, SSL, or mobile speed so your first WhatsApp message gets replies.",
      },
      {
        title: "CRM + WhatsApp + Quotes Included",
        body: "No exporting CSVs into 3 separate tools—run audits, track stages, and collect payments from one dashboard.",
      },
    ],
    faqs: [
      {
        question: "How is LeadGlut different from buying bulk CSV lead lists?",
        answer: "Bulk CSVs lack live digital audit context and are heavily over-called. LeadGlut discovers fresh prospects per query and lets you pay only ₹1 per unlocked lead.",
      },
      {
        question: "Do I have to pay upfront for thousands of unverified contacts?",
        answer: "No. Recharge from just ₹1 via Razorpay UPI and unlock leads individually as you prospect.",
      },
    ],
    ctaLabel: "Switch to Live ₹1 Leads →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "apollo-outscraper-india-alternative",
    title: "Apollo & Outscraper Alternative for India (₹1 INR)",
    metaTitle: "Apollo.io & Outscraper Alternative for Indian Agencies (₹1 UPI)",
    metaDescription:
      "Avoid expensive USD SaaS seats. Unlock Indian Google Maps & local SMB leads in INR via Razorpay UPI from ₹1 per lead with built-in WhatsApp CRM.",
    kicker: "Affordable India Stack",
    headline: "No USD credit cards. Pay ₹1 per local Indian business lead via UPI.",
    intro:
      "Western B2B databases focus on US LinkedIn SaaS titles and bill $49–$99/month. Indian digital agencies sell to local dentists, builders, salons, and showrooms—LeadGlut gives you local coverage, ₹1 UPI pricing, and built-in WhatsApp.",
    highlights: [
      {
        title: "Pay in INR Without Dollar Markups",
        body: "Start free, recharge from ₹1 via UPI/cards, and skip $99 monthly SaaS subscriptions when prospecting local businesses.",
      },
      {
        title: "WhatsApp Web & SIM SMS Built In",
        body: "Indian SMB owners close on WhatsApp and phone calls—not cold LinkedIn InMail. Run everything inside one workspace.",
      },
      {
        title: "Team Telecaller RBAC & Quotes",
        body: "Upgrade Growth Plans from ₹1/mo for multi-seat collaboration and instant client audit/quote pages.",
      },
    ],
    faqs: [
      {
        question: "Why use LeadGlut instead of foreign scraping SaaS tools?",
        answer: "Foreign scrapers only export raw CSVs in USD and leave you to wire separate CRM, WhatsApp, and audit tools. LeadGlut bundles local discovery, audits, CRM, and outreach starting at ₹1.",
      },
      {
        question: "Does LeadGlut accept Indian UPI apps?",
        answer: "Yes. Wallet recharges from ₹1 work via Razorpay UPI, cards, and netbanking.",
      },
    ],
    ctaLabel: "Try Free With UPI Wallet →",
    ctaHref: "/?signup=1",
  },
  {
    slug: "hindi-hinglish-whatsapp-lead-outreach",
    title: "Hinglish Guide: Google Maps Se Leads & WhatsApp",
    metaTitle: "Google Maps Se Business Leads Kaise Nikale — LeadGlut Guide",
    metaDescription:
      "Jaaniye kaise Indian agencies & freelancers Google Maps se ₹1/lead me verified business contacts nikal kar WhatsApp & SMS se clients close karte hain.",
    kicker: "Hinglish Growth Playbook",
    headline: "Google Maps se verified business leads nikaalo & WhatsApp par clients close karo.",
    intro:
      "Freelancers aur agencies ke liye sabse tez client lane ka tarika: bina website ya kamzor website wale high-rated local businesses dhoondho aur 60-second audit bhej kar WhatsApp par call book karo.",
    highlights: [
      {
        title: "Step 1: City & Niche Choose Karo",
        body: "Mumbai, Delhi, Surat, Indore, ya apne city ke Dentists, Salons, Builders search karo aur No-Website leads filter karo.",
      },
      {
        title: "Step 2: ₹1 Me Verified Number Unlock Karo",
        body: "Mehenge $99 tools chhodo—Razorpay UPI se sirf ₹1 se recharge karke qualified phone numbers & website gaps dekho.",
      },
      {
        title: "Step 3: Free Audit + WhatsApp Outreach",
        body: "LeadGlut ke pre-filled Hinglish WhatsApp templates aur instant audit link se high-reply follow-up chalao.",
      },
    ],
    faqs: [
      {
        question: "Kya LeadGlut mobile aur desktop dono par chalta hai?",
        answer: "Haan! Web app mobile aur laptop dono par seamlessly kaam karta hai, plus WhatsApp Web QR aur Google Messages SIM SMS support hai.",
      },
      {
        question: "Minimum wallet recharge kitna hai?",
        answer: "Sirf ₹1 se wallet top-up shuru kar sakte hain aur har unlocked lead ₹1 ka hai.",
      },
    ],
    ctaLabel: "Shuru Karein ₹1/Lead Se →",
    ctaHref: "/?signup=1",
  },
];

export const FREE_GROWTH_TOOLS = [
  {
    slug: "whatsapp-link-generator",
    title: "Free WhatsApp Link & QR Generator",
    kicker: "Zero signup · Instant",
    description:
      "Create clean wa.me click-to-chat links with custom pre-filled Hindi/English outreach messages plus downloadable QR codes for cards and websites.",
  },
  {
    slug: "website-audit-checklist",
    title: "Local Business Website Audit Grader",
    kicker: "Interactive calculator",
    description:
      "Score any prospect's website and Google Business Profile out of 100 in 15 seconds and copy a ready-to-send audit pitch for cold outreach.",
  },
  {
    slug: "outreach-templates",
    title: "Cold WhatsApp, SMS & Email Scripts",
    kicker: "12+ Proven Scripts",
    description:
      "Browse high-reply WhatsApp, SMS, and cold email templates tailored for Indian web design, SEO, dental, real estate, and restaurant clients.",
  },
  {
    slug: "roi-calculator",
    title: "Agency Lead Gen & ROI Calculator",
    kicker: "Interactive simulator",
    description:
      "Model your exact ₹1/lead LeadGlut wallet spend against close rates and average agency retainers to forecast monthly profit.",
  },
  {
    slug: "cold-call-opener-generator",
    title: "Cold Call & Voice-Note Script Generator",
    kicker: "Hindi · Hinglish · English",
    description:
      "Generate crisp 30-second phone openers and instant objection replies by niche so freelancers & telecallers book more discovery calls.",
  },
  {
    slug: "agency-proposal-maker",
    title: "Agency Quote & Package Calculator (₹)",
    kicker: "Instant WhatsApp quote",
    description:
      "Bundle websites, Google Maps SEO, and WhatsApp CRM retainers in INR and copy a client-ready proposal message in one click.",
  },
] as const;

export function parseLeadSlug(slug: string): {
  industry: GrowthIndustry;
  city: GrowthCity;
} | null {
  const parts = String(slug || "").trim().toLowerCase().split("-in-");
  if (parts.length !== 2) return null;
  const industry = GROWTH_INDUSTRIES.find((i) => i.slug === parts[0]);
  const city = GROWTH_CITIES.find((c) => c.slug === parts[1]);
  if (!industry || !city) return null;
  return { industry, city };
}

export function listAllLeadSlugPairs(): Array<{
  slug: string;
  industry: GrowthIndustry;
  city: GrowthCity;
}> {
  const list: Array<{ slug: string; industry: GrowthIndustry; city: GrowthCity }> = [];
  for (const industry of GROWTH_INDUSTRIES) {
    for (const city of GROWTH_CITIES) {
      list.push({
        slug: `${industry.slug}-in-${city.slug}`,
        industry,
        city,
      });
    }
  }
  return list;
}

export function getSolutionBySlug(slug: string): SolutionPageSpec | null {
  return SOLUTION_PAGES.find((s) => s.slug === slug) || null;
}

export function listAllSitemapPaths(): Array<{
  path: string;
  changeFrequency: "weekly" | "monthly" | "yearly";
  priority: number;
}> {
  const base: Array<{
    path: string;
    changeFrequency: "weekly" | "monthly" | "yearly";
    priority: number;
  }> = [
    { path: "/", changeFrequency: "weekly", priority: 1.0 },
    { path: "/leads", changeFrequency: "weekly", priority: 0.9 },
    { path: "/tools", changeFrequency: "weekly", priority: 0.9 },
    { path: "/our-story", changeFrequency: "monthly", priority: 0.8 },
    { path: "/contact", changeFrequency: "monthly", priority: 0.7 },
    { path: "/privacy", changeFrequency: "yearly", priority: 0.5 },
  ];

  for (const tool of FREE_GROWTH_TOOLS) {
    base.push({
      path: `/tools/${tool.slug}`,
      changeFrequency: "monthly",
      priority: 0.85,
    });
  }

  for (const sol of SOLUTION_PAGES) {
    base.push({
      path: `/solutions/${sol.slug}`,
      changeFrequency: "monthly",
      priority: 0.85,
    });
  }

  for (const item of listAllLeadSlugPairs()) {
    base.push({
      path: `/leads/${item.slug}`,
      changeFrequency: "monthly",
      priority: 0.8,
    });
  }

  return base;
}
