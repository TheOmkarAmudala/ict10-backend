// The ICL-T10 organisation structure: who leads, each department's head and duties,
// the login role each department uses on this site, and the screens it works in.
// The server has a fixed set of login roles, so several departments share one role.

const portal = (tag) => `/portal/${encodeURIComponent(tag)}`;

export const LEADERSHIP = [
  {
    id: 'founder',
    name: 'Founder | Chairman | CEO',
    duties: ['Overall vision', 'Strategic leadership', 'Investment and partnerships', 'Final oversight'],
    roles: ['super_admin'],
    tools: [
      { label: 'League dashboard and reports', to: portal('Admin: Dashboard, Reports & Audit') },
      { label: 'Approve playing rules', to: '/league-setup?tab=rules' },
      { label: 'League setup', to: '/league-setup' },
    ],
  },
  {
    id: 'coo',
    name: 'League Operations Director / COO',
    duties: ['Tournament execution', 'Daily operations', 'Department coordination', 'Control room', 'Reporting and compliance'],
    roles: ['admin'],
    tools: [
      { label: 'League setup', to: '/league-setup' },
      { label: 'Staff accounts', to: '/league-setup?tab=staff' },
      { label: 'Dashboard, reports and audit log', to: portal('Admin: Dashboard, Reports & Audit') },
    ],
  },
];

export const CORE_TEAMS = [
  {
    id: 'tournament-ops', name: 'Tournament Operations', head: 'Head – Tournament Operations', tone: 'red',
    duties: 'Overall event execution, venue coordination, match-day management, control room and stakeholder coordination.',
    roles: ['admin'],
    tools: [{ label: 'Venues', to: '/league-setup?tab=places' }, { label: 'Fixtures and match status', to: '/league-setup?tab=fixtures' }, { label: 'Incident reports', to: portal('Admin: Officials') }],
  },
  {
    id: 'cricket-ops', name: 'Cricket Operations', head: 'Head – Cricket Operations', tone: 'blue',
    duties: 'Playing conditions, team coordination, player registrations, umpires and match officials, scorers, match referee and player welfare coordination.',
    roles: ['admin'],
    tools: [{ label: 'Playing rules', to: '/league-setup?tab=rules' }, { label: 'Assign umpires and scorers', to: '/league-setup?tab=fixtures' }, { label: 'Review registrations', to: portal('Admin: Registrations') }, { label: 'Squad change requests', to: portal('Admin: Franchises & Squads') }],
  },
  {
    id: 'fixtures', name: 'Fixtures & Competition', head: 'Head – Fixtures & Competition', tone: 'green',
    duties: 'Match schedule, venue allocation, results, points table, league regulations, tie-breakers and tournament flow.',
    roles: ['admin'],
    tools: [{ label: 'Format and schedule', to: '/league-setup?tab=fixtures' }, { label: 'Points table', to: '/standings' }, { label: 'Score corrections and results', to: portal('Admin: Competition Control') }],
  },
  {
    id: 'broadcast', name: 'Broadcast & Production', head: 'Head – Broadcast & Production', tone: 'purple',
    duties: 'Live broadcast, multi-camera production, commentary, graphics, show packaging and production partner coordination.',
    roles: ['media'],
    tools: [{ label: 'Stream link on each match', to: '/league-setup?tab=fixtures' }, { label: 'Media library', to: portal('Media Library') }, { label: 'Match pages', to: '/fixtures' }],
  },
];

export const DEPARTMENTS = [
  {
    id: 'creative', name: 'Video Editing & Creative Studio', head: 'Head – Creative & Post Production',
    duties: 'Match highlights, promos, social media content, reels, graphics, photography and archived content.',
    roles: ['media'], tools: [{ label: 'Media library and collections', to: portal('Media Library') }, { label: 'Public media page', to: '/media' }],
  },
  {
    id: 'streaming', name: 'Streaming & Technology', head: 'Head – Streaming & IT',
    duties: 'Live streaming, platform integration, network and server management, backups, live scoring and digital delivery.',
    roles: ['admin'], tools: [{ label: 'Partner API keys', to: portal('Admin: Competition Control') }, { label: 'Live scoring on match pages', to: '/fixtures' }, { label: 'API self-test', to: '/self-test' }],
  },
  {
    id: 'marketing', name: 'Marketing, PR & Influencer Relations', head: 'Head – Marketing & PR',
    duties: 'Brand campaigns, digital promotions, media relations, influencer and creator management.',
    roles: ['admin', 'media'], tools: [{ label: 'News and announcements', to: portal('Admin: Content & Communication') }, { label: 'Creators and campaigns', to: portal('Admin: Brand & Sales CRM') }, { label: 'Campaign delivery', to: portal('Admin: Campaign Delivery') }],
  },
  {
    id: 'commercial', name: 'Commercial & Sponsorships', head: 'Head – Commercial & Partnerships',
    duties: 'Sponsor acquisition, brand collaborations, franchise partnerships and revenue growth.',
    roles: ['admin'], tools: [{ label: 'Sponsorship packages and enquiries', to: portal('Admin: Brand & Sales CRM') }, { label: 'Sponsors page', to: '/sponsors' }],
  },
  {
    id: 'finance', name: 'Finance & Accounts', head: 'Head – Finance',
    duties: 'Budgeting, accounting, payments, procurement, audit and financial compliance.',
    roles: ['finance'], tools: [{ label: 'Orders, refunds, settlements and payouts', to: portal('Admin: Finance & Fulfilment') }, { label: 'Official fees', to: portal('Admin: Officials') }],
  },
  {
    id: 'hr', name: 'HR & Administration', head: 'Head – HR & Admin',
    duties: 'Recruitment, contracts, staff coordination, policy and documentation, office administration.',
    roles: ['admin'], tools: [{ label: 'Staff accounts', to: '/league-setup?tab=staff' }, { label: 'Policies', to: portal('Admin: Content & Communication') }],
  },
  {
    id: 'ground', name: 'Ground & Infrastructure', head: 'Head – Ground & Infrastructure',
    duties: 'Pitch and ground maintenance, curators, turf management, venue facilities, practice nets and utilities.',
    roles: ['admin'], tools: [{ label: 'Venues', to: '/league-setup?tab=places' }],
  },
  {
    id: 'hospitality', name: 'Hospitality & Guest Relations', head: 'Head – Hospitality',
    duties: 'VIP and guest reception, travel, accommodation, food and beverage, protocol and event hospitality.',
    roles: ['admin'], tools: [{ label: 'Announcements to guests', to: portal('Admin: Content & Communication') }], gap: 'Guest lists and travel bookings are not in the system yet.',
  },
  {
    id: 'security', name: 'Security & Accreditation', head: 'Head – Security',
    duties: 'Venue security, access control, accreditation, crowd management and emergency coordination.',
    roles: ['admin'], tools: [{ label: 'Incident reports', to: portal('Admin: Officials') }, { label: 'Audit log', to: portal('Admin: Dashboard, Reports & Audit') }], gap: 'Accreditation passes are not in the system yet.',
  },
  {
    id: 'medical', name: 'Medical & Player Welfare', head: 'Head – Medical',
    duties: 'On-ground medical support, physiotherapy, injury management, player health and insurance.',
    roles: ['medical'], tools: [{ label: 'Injury records', to: portal('Medical') }],
  },
  {
    id: 'ticketing', name: 'Ticketing & Fan Experience', head: 'Head – Ticketing & Fan Experience',
    duties: 'Ticket sales, entry management, fan engagement, on-ground activities and spectator services.',
    roles: ['admin'], tools: [{ label: 'Fan support queue', to: portal('Admin: Content & Communication') }, { label: 'Fan notifications', to: portal('Notifications & Support') }], gap: 'Ticket sales and gate entry are not in the system yet.',
  },
  {
    id: 'logistics', name: 'Logistics & Transport', head: 'Head – Logistics',
    duties: 'Equipment movement, team transport, venue logistics, inventory and material management.',
    roles: ['admin'], tools: [{ label: 'Kit stock and dispatch', to: portal('Admin: Finance & Fulfilment') }, { label: 'Kit packages', to: portal('Admin: Registrations') }],
  },
  {
    id: 'digital', name: 'Digital Technology & Data Management', head: 'Head – Digital & Data',
    duties: 'Website and app operations, registrations, live scoring, data analytics and reporting.',
    roles: ['admin'], tools: [{ label: 'Reports', to: portal('Admin: Dashboard, Reports & Audit') }, { label: 'Site analytics', to: portal('Admin: Content & Communication') }, { label: 'Workspace (every API)', to: '/portal' }],
  },
  {
    id: 'volunteers', name: 'Volunteer Management', head: 'Head – Volunteers',
    duties: 'Volunteer recruitment, training, deployment and match-day coordination.',
    roles: ['admin'], tools: [{ label: 'Training modules', to: portal('Learning & Opportunities') }], gap: 'Volunteer rosters are not in the system yet.',
  },
  {
    id: 'compliance', name: 'Compliance & Integrity', head: 'Head – Compliance',
    duties: 'Code of conduct, anti-corruption awareness, legal and regulatory compliance, dispute handling.',
    roles: ['admin'], tools: [{ label: 'Cases and hearings', to: portal('Appeals, Petitions & Complaints') }, { label: 'Discipline', to: portal('Admin: Discipline') }, { label: 'Privacy requests', to: portal('Privacy & My Data') }, { label: 'Published decisions', to: '/decisions' }],
  },
  {
    id: 'events', name: 'Ceremony & Event Management', head: 'Head – Events',
    duties: 'Opening ceremony, mid-league events, award distribution, closing ceremony and league events.',
    roles: ['admin'], tools: [{ label: 'News and announcements', to: portal('Admin: Content & Communication') }], gap: 'Event run sheets are not in the system yet.',
  },
];

export const CONTROL_ROOM = {
  name: 'Tournament Control Room',
  duties: 'Central coordination and incident management',
  commands: [
    { name: 'Cricket Command', covers: 'Matches, umpires, scoring, teams', tone: 'green' },
    { name: 'Broadcast Command', covers: 'Production, streaming, technical', tone: 'blue' },
    { name: 'Venue Command', covers: 'Ground, security, medical, hospitality', tone: 'amber' },
    { name: 'Event Command', covers: 'Guests, ticketing, volunteers, logistics', tone: 'purple' },
  ],
};

export const OUTCOMES = [
  'Professional and seamless tournament execution',
  'High-quality broadcast and digital reach',
  'Player, guest and fan-centric experience',
  'Strong commercial and sponsorship value',
  'Operational transparency and compliance',
  'Scalable model for future seasons',
];

export const OBJECTIVE = 'To deliver a world-class, influencer-driven T10 cricket league with professional operations, seamless broadcasting, strong brand partnerships and an exceptional experience for players, fans and partners.';

/** Every position, for the staff account form. */
export const ALL_POSITIONS = [
  ...LEADERSHIP.map((p) => ({ id: p.id, name: p.name, title: p.name, roles: p.roles })),
  ...CORE_TEAMS.map((p) => ({ id: p.id, name: p.name, title: p.head, roles: p.roles })),
  ...DEPARTMENTS.map((p) => ({ id: p.id, name: p.name, title: p.head, roles: p.roles })),
];
