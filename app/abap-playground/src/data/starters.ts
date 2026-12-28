import type { SourceFile, StarterTemplate } from '../types/playground';

export const DMO_REFERENCE_TABLES = [
  { name: '/DMO/TRAVEL', description: 'Flight Reference: Travel Roots (6 rows)' },
  { name: '/DMO/BOOKING', description: 'Flight Reference: Bookings (9 rows)' },
  { name: '/DMO/FLIGHT', description: 'Flight Reference: Scheduled Flights (10 rows)' },
  { name: '/DMO/CARRIER', description: 'Flight Reference: Airlines (6 rows)' },
  { name: '/DMO/CONNECTION', description: 'Flight Reference: Routes & Distances (7 rows)' },
  { name: '/DMO/CUSTOMER', description: 'Flight Reference: Passengers (6 rows)' },
  { name: '/DMO/AGENCY', description: 'Flight Reference: Travel Agencies (4 rows)' },
] as const;

export const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    id: 'rap-managed-travel',
    title: 'Managed RAP Business Object (CDS + BDEF + Behavior Pool + EML)',
    category: 'Full-Stack RAP',
    summary:
      'End-to-end Managed RAP Travel BO with managed auto-numbering, ON MODIFY determination, custom acceptTravel action, ON SAVE date validation, and EML consumer.',
    tags: ['RAP', 'BDEF', 'EML', 'CDS', 'Save Sequence'],
    defaultActiveFile: 'zcl_rap_eml_demo.clas.abap',
    files: [
      {
        name: 'zi_rap_travel.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Managed RAP Travel BO'
define root view entity ZI_RAP_Travel
  as select from /dmo/travel
{
  key travel_id      as TravelId,
      agency_id      as AgencyId,
      customer_id    as CustomerId,
      begin_date     as BeginDate,
      end_date       as EndDate,
      total_price    as TotalPrice,
      currency_code  as CurrencyCode,
      description    as Description,
      overall_status as OverallStatus
}
`,
      },
      {
        name: 'zi_rap_travel.bdef.asbdef',
        content: `managed implementation in class zbp_i_rap_travel unique;
strict ( 2 );

define behavior for ZI_RAP_Travel alias Travel
persistent table /dmo/travel
lock master
authorization master ( instance )
{
  create;
  update;
  delete;

  field ( readonly, numbering : managed ) TravelId;

  action acceptTravel result [1] $self;

  determination setInitialStatus on modify { create; }
  validation validateDates on save { create; update; field BeginDate, EndDate; }

  mapping for /dmo/travel
  {
    TravelId      = travel_id;
    AgencyId      = agency_id;
    CustomerId    = customer_id;
    BeginDate     = begin_date;
    EndDate       = end_date;
    TotalPrice    = total_price;
    CurrencyCode  = currency_code;
    Description   = description;
    OverallStatus = overall_status;
  }
}
`,
      },
      {
        name: 'zbp_i_rap_travel.clas.abap',
        content: `CLASS lhc_travel DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS acceptTravel FOR MODIFY
      IMPORTING keys FOR ACTION Travel~acceptTravel
      RESULT result.

    METHODS setInitialStatus FOR DETERMINE ON MODIFY
      IMPORTING keys FOR Travel~setInitialStatus.

    METHODS validateDates FOR VALIDATE ON SAVE
      IMPORTING keys FOR Travel~validateDates.
ENDCLASS.

CLASS lhc_travel IMPLEMENTATION.
  METHOD setInitialStatus.
    READ ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      FIELDS ( OverallStatus ) WITH CORRESPONDING #( keys )
      RESULT FINAL(lt_travels).

    MODIFY ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR t IN lt_travels WHERE ( OverallStatus IS INITIAL )
                    ( %tky = t-%tky OverallStatus = 'O' ) ).
  ENDMETHOD.

  METHOD acceptTravel.
    MODIFY ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR k IN keys ( %tky = k-%tky OverallStatus = 'A' ) ).

    READ ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT FINAL(lt_updated).

    result = VALUE #( FOR t IN lt_updated ( %tky = t-%tky %param = t ) ).
  ENDMETHOD.

  METHOD validateDates.
    READ ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      FIELDS ( BeginDate EndDate ) WITH CORRESPONDING #( keys )
      RESULT FINAL(lt_travels).

    LOOP AT lt_travels INTO FINAL(ls_travel).
      IF ls_travel-EndDate < ls_travel-BeginDate.
        APPEND VALUE #( %tky = ls_travel-%tky ) TO failed-travel.
        APPEND VALUE #(
          %tky = ls_travel-%tky
          %msg = new_message_with_text( text = \`EndDate must not precede BeginDate\` )
        ) TO reported-travel.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zcl_rap_eml_demo.clas.abap',
        content: `CLASS zcl_rap_eml_demo DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_rap_eml_demo IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " 1. Create a new Travel via EML (auto-numbering + setInitialStatus -> 'O')
    MODIFY ENTITIES OF ZI_RAP_Travel
      ENTITY Travel
      CREATE FIELDS ( AgencyId CustomerId BeginDate EndDate TotalPrice CurrencyCode Description )
      WITH VALUE #( (
        %cid         = 'NEW_TRIP'
        AgencyId     = '070001'
        CustomerId   = '000001'
        BeginDate    = '20270601'
        EndDate      = '20270610'
        TotalPrice   = '1850.00'
        CurrencyCode = 'EUR'
        Description  = \`SAP Devtoberfest RAP Live Demo\`
      ) )
      MAPPED FINAL(ls_mapped).

    FINAL(lv_id) = ls_mapped-travel[ 1 ]-TravelId.

    READ ENTITIES OF ZI_RAP_Travel
      ENTITY Travel FIELDS ( TravelId OverallStatus Description )
      WITH VALUE #( ( TravelId = lv_id ) )
      RESULT FINAL(lt_in_buffer).
    out->write( data = lt_in_buffer name = '1. Transactional Buffer after CREATE + Determination' ).

    " 2. Execute RAP Action 'acceptTravel' -> flips Status to 'A'
    MODIFY ENTITIES OF ZI_RAP_Travel
      ENTITY Travel
      EXECUTE acceptTravel
      FROM VALUE #( ( TravelId = lv_id ) )
      RESULT FINAL(lt_act_res).
    out->write( |2. Action acceptTravel result status: { lt_act_res[ 1 ]-%param-OverallStatus }| ).

    " 3. Trigger RAP Save Sequence (runs validateDates -> persists to /dmo/travel!)
    COMMIT ENTITIES RESPONSE OF ZI_RAP_Travel FAILED FINAL(ls_failed).

    SELECT FROM /dmo/travel
      FIELDS travel_id, customer_id, total_price, overall_status, description
      WHERE travel_id = @lv_id
      INTO TABLE @FINAL(lt_persisted).
    out->write( data = lt_persisted name = '3. Persisted in /DMO/TRAVEL after COMMIT ENTITIES' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'cds-associations-sql',
    title: 'CDS View Entity with Association Path & F8 Data Preview',
    category: 'CDS & ABAP SQL',
    summary:
      'Define a CDS View Entity over /DMO/TRAVEL with a _Customer association path expression, preview with F8, and query it from ABAP SQL.',
    tags: ['CDS', 'Association', 'F8 Preview', 'ABAP SQL'],
    defaultActiveFile: 'zcl_travel_report.clas.abap',
    files: [
      {
        name: 'zi_accepted_travel.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Accepted Travels with Customer Details'
define view entity ZI_Accepted_Travel
  as select from /dmo/travel as Travel
  association [0..1] to /dmo/customer as _Customer
    on $projection.CustomerId = _Customer.customer_id
{
  key Travel.travel_id     as TravelId,
      Travel.customer_id   as CustomerId,
      _Customer.first_name as FirstName,
      _Customer.last_name  as LastName,
      _Customer.city       as City,
      Travel.total_price   as TotalPrice,
      Travel.currency_code as CurrencyCode,
      Travel.description   as Description
}
where Travel.overall_status = 'A'
`,
      },
      {
        name: 'zcl_travel_report.clas.abap',
        content: `CLASS zcl_travel_report DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_travel_report IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    FINAL(lv_currency) = 'EUR'.

    SELECT FROM ZI_Accepted_Travel
      FIELDS TravelId, LastName, City, TotalPrice, Description
      WHERE CurrencyCode = @lv_currency
      ORDER BY TotalPrice DESCENDING
      INTO TABLE @FINAL(lt_eur_travels).

    out->write( data = lt_eur_travels name = 'Accepted EUR Travels' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'abap-sql-kpis',
    title: 'ABAP SQL Aggregations: INNER JOIN, GROUP BY & HAVING',
    category: 'CDS & ABAP SQL',
    summary:
      'Compute airline revenue KPIs across /DMO/FLIGHT and /DMO/CARRIER using COUNT, SUM, AVG, GROUP BY, and HAVING.',
    tags: ['ABAP SQL', 'JOIN', 'GROUP BY', '/DMO/FLIGHT'],
    files: [
      {
        name: 'zcl_flight_kpis.clas.abap',
        content: `CLASS zcl_flight_kpis DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_flight_kpis IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    SELECT FROM /dmo/flight AS f
      INNER JOIN /dmo/carrier AS c ON f~carrier_id = c~carrier_id
      FIELDS c~carrier_id   AS id,
             c~name         AS airline,
             COUNT( * )     AS flights,
             SUM( f~price ) AS total_fare,
             AVG( f~price ) AS avg_fare
      GROUP BY c~carrier_id, c~name
      HAVING COUNT( * ) >= 1
      ORDER BY total_fare DESCENDING
      INTO TABLE @FINAL(lt_airline_kpis).

    out->write( data = lt_airline_kpis name = 'Airline Revenue KPIs (/DMO/FLIGHT)' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'hybrid-itab-sql',
    title: 'Hybrid ABAP SQL: Joining @lt_itab with Database Tables',
    category: 'CDS & ABAP SQL',
    summary:
      'Join an in-memory ABAP internal table (@lt_tiers) directly with /DMO/CARRIER using modern ABAP Cloud SQL.',
    tags: ['ABAP SQL', '@lt_itab', 'Hybrid Join'],
    files: [
      {
        name: 'hybrid_itab_sql.abap',
        content: `TYPES: BEGIN OF ty_alliance,
         carr TYPE c LENGTH 3,
         tier TYPE string,
       END OF ty_alliance.
TYPES ty_alliances TYPE STANDARD TABLE OF ty_alliance WITH EMPTY KEY.

FINAL(lt_tiers) = VALUE ty_alliances(
  ( carr = 'LH' tier = \`Star Alliance Senator\` )
  ( carr = 'SQ' tier = \`KrisFlyer Solitaire\` )
  ( carr = 'BA' tier = \`Oneworld Emerald\` )
).

SELECT FROM @lt_tiers AS t
  INNER JOIN /dmo/carrier AS c ON t~carr = c~carrier_id
  FIELDS c~carrier_id, c~name AS airline, c~currency_code, t~tier
  ORDER BY c~carrier_id ASCENDING
  INTO TABLE @FINAL(lt_partner_carriers).

out->write( data = lt_partner_carriers name = 'In-Memory @lt_tiers Joined with /DMO/CARRIER' ).
`,
      },
    ],
  },
  {
    id: 'functional-expressions',
    title: 'Constructor Expressions: VALUE, REDUCE, FILTER & COND',
    category: 'Modern ABAP Syntax',
    summary:
      'Functional table comprehensions (VALUE ... FOR ... WHERE), REDUCE accumulations, COND/SWITCH branching, and packed decimal math.',
    tags: ['VALUE', 'REDUCE', 'COND', 'Functional ABAP'],
    files: [
      {
        name: 'zcl_functional_abap.clas.abap',
        content: `CLASS zcl_functional_abap DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_functional_abap IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    TYPES: BEGIN OF ty_booking,
             carrier TYPE c LENGTH 3,
             seats   TYPE i,
             amount  TYPE p LENGTH 10 DECIMALS 2,
           END OF ty_booking.
    TYPES ty_bookings TYPE STANDARD TABLE OF ty_booking WITH EMPTY KEY.

    FINAL(lt_all) = VALUE ty_bookings(
      ( carrier = 'LH' seats = 2  amount = '920.00' )
      ( carrier = 'AA' seats = 1  amount = '410.50' )
      ( carrier = 'LH' seats = 4  amount = '1840.00' )
      ( carrier = 'SQ' seats = 2  amount = '2450.75' )
    ).

    FINAL(lt_premium) = VALUE ty_bookings(
      FOR b IN lt_all WHERE ( amount >= 900 )
      ( carrier = b-carrier seats = b-seats amount = b-amount )
    ).

    FINAL(lv_total) = REDUCE i(
      INIT sum = 0
      FOR row IN lt_premium
      NEXT sum = sum + row-amount
    ).

    out->write( data = lt_premium name = 'Premium Bookings (>= 900)' ).
    out->write( |Rounded Premium Revenue: { lv_total } EUR| ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'scratchpad-quickstart',
    title: 'Scratchpad Mode Quickstart (Zero Class Boilerplate)',
    category: 'Modern ABAP Syntax',
    summary:
      'Write modern ABAP Cloud statements directly with `out` implicitly bound, then click "Expand to ADT Class" whenever you want a global class.',
    tags: ['Scratchpad', 'Beginner', 'String Templates'],
    files: [
      {
        name: 'scratchpad.abap',
        content: `* Scratchpad Mode: try hovering 'lt_flights' or typing 'out->' or 'sy-'!
FINAL(lv_release) = 2026.
FINAL(lv_msg)     = |Hello ABAP Cloud { lv_release } — SAP Fiori Horizon Web IDE!|.
out->write( lv_msg ).

TYPES: BEGIN OF ty_flight,
         carrid TYPE c LENGTH 3,
         connid TYPE n LENGTH 4,
         price  TYPE p LENGTH 8 DECIMALS 2,
       END OF ty_flight.
TYPES ty_flights TYPE STANDARD TABLE OF ty_flight WITH EMPTY KEY.

FINAL(lt_flights) = VALUE ty_flights(
  ( carrid = 'LH' connid = 400 price = '849.50' )
  ( carrid = 'SQ' connid = 26  price = '1290.00' )
  ( carrid = 'UA' connid = 901 price = '675.25' )
).

out->write( data = lt_flights name = 'Sample Flights' ).
`,
      },
    ],
  },
  {
    id: 'abap-unit-tdd',
    title: 'ABAP Unit Test-Driven Development (FOR TESTING)',
    category: 'Testing & Clean Core',
    summary:
      'Write production classes alongside `FOR TESTING` test classes and verify assertions with `cl_abap_unit_assert`.',
    tags: ['ABAP Unit', 'TDD', 'cl_abap_unit_assert'],
    runUnitOnLoad: true,
    files: [
      {
        name: 'zcl_tax_calculator.clas.abap',
        content: `CLASS lcl_tax DEFINITION.
  PUBLIC SECTION.
    TYPES ty_money TYPE p LENGTH 8 DECIMALS 2.
    CLASS-METHODS gross
      IMPORTING net TYPE ty_money
      RETURNING VALUE(rv_gross) TYPE ty_money.
ENDCLASS.

CLASS lcl_tax IMPLEMENTATION.
  METHOD gross.
    rv_gross = net * '1.19'.
  ENDMETHOD.
ENDCLASS.

CLASS ltcl_tax_test DEFINITION FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.
  PRIVATE SECTION.
    METHODS test_standard_vat FOR TESTING.
    METHODS test_commercial_rounding FOR TESTING.
ENDCLASS.

CLASS ltcl_tax_test IMPLEMENTATION.
  METHOD test_standard_vat.
    cl_abap_unit_assert=>assert_equals(
      act = lcl_tax=>gross( '100.00' )
      exp = '119.00' ).
  ENDMETHOD.

  METHOD test_commercial_rounding.
    cl_abap_unit_assert=>assert_equals(
      act = lcl_tax=>gross( '19.95' )
      exp = '23.74' ).
  ENDMETHOD.
ENDCLASS.

out->write( |Sample gross(19.95) = { lcl_tax=>gross( '19.95' ) }| ).
`,
      },
    ],
  },
  {
    id: 'abap-2611-2702-nextgen',
    title: 'ABAP 2611 / 2702 Next-Gen Syntax Showcase',
    category: 'Modern ABAP Syntax',
    summary:
      'Typed literals (`string`...``, `d`...``, `t`...``), native Boolean `TYPE b` & first-class Boolean expressions, polymorphic `TYPE ANY STRUCTURE CONTAINING`, `DELETE DUPLICATES`, recursive/circular structure refs, `CALL TRANSFORMATION` camelCase, and `cl_csv_writer`.',
    tags: ['2611', '2702', 'Typed Literals', 'Polymorphic Struct', 'CSV', 'Boolean b'],
    files: [
      {
        name: 'zcl_abap_2611_showcase.clas.abap',
        content: `CLASS zcl_abap_2611_showcase DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.

    " 1. Polymorphic Structure (2611 / 2027): order-independent + structural elasticity
    TYPES ty_priced TYPE ANY STRUCTURE CONTAINING
      net_amount TYPE i
      tax_amount TYPE i.

    CLASS-METHODS total_gross
      IMPORTING is_item TYPE ty_priced
      RETURNING VALUE(rv_gross) TYPE i.
ENDCLASS.

CLASS zcl_abap_2611_showcase IMPLEMENTATION.
  METHOD total_gross.
    rv_gross = is_item-net_amount + is_item-tax_amount.
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    " 2. Typed Literals (2611) & Native Boolean TYPE b + First-Class Boolean Expressions (2702)
    FINAL(lv_title)   = string\`ABAP 2611 / 2702 Live in WebAssembly\`.
    FINAL(lv_cutoff)  = d\`20271231\`.
    FINAL(lv_dep)     = t\`1253\`.
    DATA  lv_enabled  TYPE b VALUE true.
    FINAL(lv_is_2027) = lv_enabled AND lv_cutoff >= d\`20270101\`.

    out->write( |{ lv_title } \\| Cutoff={ lv_cutoff } { lv_dep } \\| Valid={ lv_is_2027 }| ).

    " 3. Polymorphic Structure call preserving extra components + IS COMPATIBLE WITH
    TYPES: BEGIN OF ty_invoice,
             invoice_id TYPE string,
             tax_amount TYPE i,
             currency   TYPE c LENGTH 3,
             net_amount TYPE i,
           END OF ty_invoice.

    FINAL(ls_inv) = VALUE ty_invoice(
      invoice_id = \`INV-2027-01\`
      net_amount = 800
      tax_amount = 152
      currency   = 'EUR' ).

    out->write( |Polymorphic Gross={ total_gross( ls_inv ) } Compatible={ ls_inv IS COMPATIBLE WITH ty_priced }| ).

    " 4. Recursive & Circular Structure References (2611 / 2702)
    TYPES: BEGIN OF ty_node,
             val  TYPE i,
             next TYPE REF TO ty_node,
           END OF ty_node.

    DATA(lr_head) = NEW ty_node( val = 10 next = NEW ty_node( val = 20 next = NEW ty_node( val = 30 ) ) ).
    out->write( |Linked List: { lr_head->val } -> { lr_head->next->val } -> { lr_head->next->next->val }| ).

    " 5. DELETE DUPLICATES Without Sorting + Kernel CSV API (CL_CSV_WRITER) + CamelCase CALL TRANSFORMATION
    TYPES: BEGIN OF ty_tag,
             code  TYPE c LENGTH 3,
             label TYPE string,
           END OF ty_tag.
    DATA lt_tags TYPE STANDARD TABLE OF ty_tag WITH KEY code.
    lt_tags = VALUE #(
      ( code = 'SQ' label = \`Singapore, Changi\` )
      ( code = 'LH' label = \`Frankfurt "Hub"\` )
      ( code = 'SQ' label = \`Duplicate Unsorted\` )
    ).
    DELETE DUPLICATES FROM lt_tags COMPARING code.

    FINAL(lo_csv) = cl_csv_writer=>new( separator = ',' header = abap_true ).
    lo_csv->write_table( lt_tags ).
    out->write( data = lo_csv->get_csv( ) name = 'CL_CSV_WRITER Output (Unsorted Deduped)' ).

    DATA lv_json TYPE string.
    CALL TRANSFORMATION id
      OPTIONS name_handling = \`lower_camel_case\`
      SOURCE invoice_data = ls_inv
      RESULT JSON lv_json.
    out->write( data = lv_json name = 'CALL TRANSFORMATION id (lower_camel_case)' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'advanced-sql-and-stdlib',
    title: 'Advanced ABAP SQL (CTE + Window Functions) & Cloud Stdlib',
    category: 'CDS & ABAP SQL',
    summary:
      'Common Table Expressions (`WITH +cte`), `ROW_NUMBER` / `SUM OVER( PARTITION BY ... )`, `CURRENCY_CONVERSION`, `RANGE OF`, `LOOP AT ... GROUP BY`, `/ui2/cl_json`, `cl_system_uuid`, and RTTI.',
    tags: ['CTE', 'Window Functions', 'RANGE OF', 'GROUP BY', 'JSON', 'UUID'],
    files: [
      {
        name: 'zcl_sql_analytics.clas.abap',
        content: `CLASS zcl_sql_analytics DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_sql_analytics IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    DATA lr_carriers TYPE RANGE OF /dmo/carrier_id.
    lr_carriers = VALUE #(
      ( sign = 'I' option = 'EQ' low = 'LH' )
      ( sign = 'I' option = 'EQ' low = 'SQ' )
      ( sign = 'I' option = 'EQ' low = 'UA' )
    ).

    WITH +converted AS (
      SELECT FROM /dmo/flight
        FIELDS carrier_id,
               connection_id,
               flight_date,
               CURRENCY_CONVERSION(
                 amount             = price,
                 source_currency    = currency_code,
                 target_currency    = 'EUR',
                 exchange_rate_date = flight_date ) AS price_eur
        WHERE carrier_id IN @lr_carriers
    )
    SELECT FROM +converted
      FIELDS carrier_id,
             connection_id,
             price_eur,
             ROW_NUMBER( ) OVER( PARTITION BY carrier_id ORDER BY price_eur DESCENDING ) AS rank_in_airline,
             SUM( price_eur ) OVER( PARTITION BY carrier_id ) AS airline_eur_total
      ORDER BY carrier_id ASCENDING, rank_in_airline ASCENDING
      INTO TABLE @FINAL(lt_analytics).

    out->write( data = lt_analytics name = 'CTE + Window Functions + FX Conversion (EUR)' ).

    FINAL(lv_uuid) = cl_system_uuid=>create_uuid_c36_static( ).
    FINAL(lv_json) = /ui2/cl_json=>serialize(
      data        = lt_analytics[ 1 ]
      pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).

    out->write( |Run UUID: { lv_uuid }| ).
    out->write( |Top Row JSON: { lv_json }| ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'clean-core-gatekeeper',
    title: 'Clean Core Lab: Migrating Legacy R/3 to ABAP Cloud',
    category: 'Testing & Clean Core',
    summary:
      'See how the ABAP Cloud Gatekeeper flags classic REPORT, ADD, MOVE, and WRITE statements with 1-click Quick Fixes.',
    tags: ['Clean Core', 'Gatekeeper', 'Quick Fix'],
    files: [
      {
        name: 'legacy_migration.abap',
        content: `* Hover the red underlines or click Quick Fix in the Problems tab!
REPORT z_legacy_report.
DATA lv_total TYPE i VALUE 10.
ADD 32 TO lv_total.
MOVE lv_total TO DATA(lv_final).
WRITE lv_final.
`,
      },
    ],
  },
];

export type ArtifactKind = 'class' | 'unit' | 'cds' | 'bdef' | 'scratchpad';

export function buildNewArtifactFile(kind: ArtifactKind, rawName: string): SourceFile {
  const clean = rawName
    .trim()
    .replace(/\.[a-z.]+$/i, '')
    .replace(/[^a-zA-Z0-9_/]/g, '_') || 'z_custom';
  const low = clean.toLowerCase();

  switch (kind) {
    case 'class':
      return {
        name: `${low}.clas.abap`,
        content: `CLASS ${low} DEFINITION\n  PUBLIC\n  FINAL\n  CREATE PUBLIC.\n\n  PUBLIC SECTION.\n    INTERFACES if_oo_adt_classrun.\nENDCLASS.\n\nCLASS ${low} IMPLEMENTATION.\n  METHOD if_oo_adt_classrun~main.\n    out->write( \`Hello from ${low}!\` ).\n  ENDMETHOD.\nENDCLASS.\n`,
      };
    case 'unit':
      return {
        name: `${low}.clas.abap`,
        content: `CLASS ${low} DEFINITION FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.\n  PRIVATE SECTION.\n    METHODS test_first FOR TESTING.\nENDCLASS.\n\nCLASS ${low} IMPLEMENTATION.\n  METHOD test_first.\n    cl_abap_unit_assert=>assert_equals( act = 2 + 2 exp = 4 ).\n  ENDMETHOD.\nENDCLASS.\n`,
      };
    case 'cds':
      return {
        name: `${low}.ddls.asddls`,
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED\n@EndUserText.label: '${clean}'\ndefine view entity ${clean}\n  as select from /dmo/flight\n{\n  key carrier_id    as CarrierId,\n  key connection_id as ConnectionId,\n      flight_date   as FlightDate,\n      price         as Price,\n      currency_code as CurrencyCode\n}\n`,
      };
    case 'bdef':
      return {
        name: `${low}.bdef.asbdef`,
        content: `managed implementation in class zbp_${low} unique;\nstrict ( 2 );\n\ndefine behavior for ${clean} alias Entity\npersistent table /dmo/travel\nlock master\n{\n  create;\n  update;\n  delete;\n}\n`,
      };
    case 'scratchpad':
      return {
        name: `${low}.abap`,
        content: `FINAL(lv_greeting) = |Hello from ${low}!|.\nout->write( lv_greeting ).\n`,
      };
  }
}
