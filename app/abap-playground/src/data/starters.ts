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
      RESULT FINAL(travels).

    MODIFY ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR travel IN travels WHERE ( OverallStatus IS INITIAL )
                    ( %tky = travel-%tky OverallStatus = 'O' ) ).
  ENDMETHOD.

  METHOD acceptTravel.
    MODIFY ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = 'A' ) ).

    READ ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT FINAL(updated_travels).

    result = VALUE #( FOR travel IN updated_travels ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.

  METHOD validateDates.
    READ ENTITIES OF ZI_RAP_Travel IN LOCAL MODE
      ENTITY Travel
      FIELDS ( BeginDate EndDate ) WITH CORRESPONDING #( keys )
      RESULT FINAL(travels).

    LOOP AT travels INTO FINAL(travel).
      IF travel-EndDate < travel-BeginDate.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #(
          %tky = travel-%tky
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
      MAPPED FINAL(mapped_entities).

    FINAL(travel_id) = mapped_entities-travel[ 1 ]-TravelId.

    READ ENTITIES OF ZI_RAP_Travel
      ENTITY Travel FIELDS ( TravelId OverallStatus Description )
      WITH VALUE #( ( TravelId = travel_id ) )
      RESULT FINAL(buffered_travels).
    out->write( data = buffered_travels name = '1. Transactional Buffer after CREATE + Determination' ).

    " 2. Execute RAP Action 'acceptTravel' -> flips Status to 'A'
    MODIFY ENTITIES OF ZI_RAP_Travel
      ENTITY Travel
      EXECUTE acceptTravel
      FROM VALUE #( ( TravelId = travel_id ) )
      RESULT FINAL(action_results).
    out->write( |2. Action acceptTravel result status: { action_results[ 1 ]-%param-OverallStatus }| ).

    " 3. Trigger RAP Save Sequence (runs validateDates -> persists to /dmo/travel!)
    COMMIT ENTITIES RESPONSE OF ZI_RAP_Travel FAILED FINAL(failed_commit).

    SELECT FROM /dmo/travel
      FIELDS travel_id, customer_id, total_price, overall_status, description
      WHERE travel_id = @travel_id
      INTO TABLE @FINAL(persisted_travels).
    out->write( data = persisted_travels name = '3. Persisted in /DMO/TRAVEL after COMMIT ENTITIES' ).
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
    FINAL(currency) = 'EUR'.

    SELECT FROM ZI_Accepted_Travel
      FIELDS TravelId, LastName, City, TotalPrice, Description
      WHERE CurrencyCode = @currency
      ORDER BY TotalPrice DESCENDING
      INTO TABLE @FINAL(eur_travels).

    out->write( data = eur_travels name = 'Accepted EUR Travels' ).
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
      INTO TABLE @FINAL(airline_kpis).

    out->write( data = airline_kpis name = 'Airline Revenue KPIs (/DMO/FLIGHT)' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'hybrid-itab-sql',
    title: 'Hybrid ABAP SQL: Joining In-Memory Internal Tables with Database Tables',
    category: 'CDS & ABAP SQL',
    summary:
      'Join an in-memory ABAP internal table (@airline_tiers) directly with /DMO/CARRIER using modern ABAP Cloud SQL.',
    tags: ['ABAP SQL', '@itab', 'Hybrid Join'],
    files: [
      {
        name: 'hybrid_itab_sql.abap',
        content: `TYPES: BEGIN OF alliance,
         carr TYPE c LENGTH 3,
         tier TYPE string,
       END OF alliance.
TYPES alliances TYPE STANDARD TABLE OF alliance WITH EMPTY KEY.

FINAL(airline_tiers) = VALUE alliances(
  ( carr = 'LH' tier = \`Star Alliance Senator\` )
  ( carr = 'SQ' tier = \`KrisFlyer Solitaire\` )
  ( carr = 'BA' tier = \`Oneworld Emerald\` )
).

SELECT FROM @airline_tiers AS t
  INNER JOIN /dmo/carrier AS c ON t~carr = c~carrier_id
  FIELDS c~carrier_id, c~name AS airline, c~currency_code, t~tier
  ORDER BY c~carrier_id ASCENDING
  INTO TABLE @FINAL(partner_carriers).

out->write( data = partner_carriers name = 'In-Memory @airline_tiers Joined with /DMO/CARRIER' ).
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
    TYPES: BEGIN OF booking,
             carrier TYPE c LENGTH 3,
             seats   TYPE i,
             amount  TYPE p LENGTH 10 DECIMALS 2,
           END OF booking.
    TYPES bookings TYPE STANDARD TABLE OF booking WITH EMPTY KEY.

    FINAL(all_bookings) = VALUE bookings(
      ( carrier = 'LH' seats = 2  amount = '920.00' )
      ( carrier = 'AA' seats = 1  amount = '410.50' )
      ( carrier = 'LH' seats = 4  amount = '1840.00' )
      ( carrier = 'SQ' seats = 2  amount = '2450.75' )
    ).

    FINAL(premium_bookings) = VALUE bookings(
      FOR entry IN all_bookings WHERE ( amount >= 900 )
      ( carrier = entry-carrier seats = entry-seats amount = entry-amount )
    ).

    FINAL(total_revenue) = REDUCE i(
      INIT sum = 0
      FOR row IN premium_bookings
      NEXT sum = sum + row-amount
    ).

    out->write( data = premium_bookings name = 'Premium Bookings (>= 900)' ).
    out->write( |Rounded Premium Revenue: { total_revenue } EUR| ).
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
        content: `* Scratchpad Mode: try hovering 'flights' or typing 'out->' or 'sy-'!
FINAL(release_year) = 2026.
FINAL(message)      = |Hello ABAP Cloud { release_year } — SAP Fiori Horizon Web IDE!|.
out->write( message ).

TYPES: BEGIN OF flight,
         carrid TYPE c LENGTH 3,
         connid TYPE n LENGTH 4,
         price  TYPE p LENGTH 8 DECIMALS 2,
       END OF flight.
TYPES flights_table TYPE STANDARD TABLE OF flight WITH EMPTY KEY.

FINAL(flights) = VALUE flights_table(
  ( carrid = 'LH' connid = 400 price = '849.50' )
  ( carrid = 'SQ' connid = 26  price = '1290.00' )
  ( carrid = 'UA' connid = 901 price = '675.25' )
).

out->write( data = flights name = 'Sample Flights' ).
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
    TYPES money TYPE p LENGTH 8 DECIMALS 2.
    CLASS-METHODS gross
      IMPORTING net           TYPE money
      RETURNING VALUE(result) TYPE money.
ENDCLASS.

CLASS lcl_tax IMPLEMENTATION.
  METHOD gross.
    result = net * '1.19'.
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
    TYPES priced_item TYPE ANY STRUCTURE CONTAINING
      net_amount TYPE i
      tax_amount TYPE i.

    CLASS-METHODS total_gross
      IMPORTING item          TYPE priced_item
      RETURNING VALUE(result) TYPE i.
ENDCLASS.

CLASS zcl_abap_2611_showcase IMPLEMENTATION.
  METHOD total_gross.
    result = item-net_amount + item-tax_amount.
  ENDMETHOD.

  METHOD if_oo_adt_classrun~main.
    " 2. Typed Literals (2611) & Native Boolean TYPE b + First-Class Boolean Expressions (2702)
    FINAL(title)          = string\`ABAP 2611 / 2702 Live in WebAssembly\`.
    FINAL(cutoff_date)    = d\`20271231\`.
    FINAL(departure_time) = t\`1253\`.
    DATA  is_enabled      TYPE b VALUE true.
    FINAL(is_2027)        = is_enabled AND cutoff_date >= d\`20270101\`.

    out->write( |{ title } \\| Cutoff={ cutoff_date } { departure_time } \\| Valid={ is_2027 }| ).

    " 3. Polymorphic Structure call preserving extra components + IS COMPATIBLE WITH
    TYPES: BEGIN OF invoice_record,
             invoice_id TYPE string,
             tax_amount TYPE i,
             currency   TYPE c LENGTH 3,
             net_amount TYPE i,
           END OF invoice_record.

    FINAL(invoice) = VALUE invoice_record(
      invoice_id = \`INV-2027-01\`
      net_amount = 800
      tax_amount = 152
      currency   = 'EUR' ).

    out->write( |Polymorphic Gross={ total_gross( invoice ) } Compatible={ invoice IS COMPATIBLE WITH priced_item }| ).

    " 4. Recursive & Circular Structure References (2611 / 2702)
    TYPES: BEGIN OF list_node,
             val  TYPE i,
             next TYPE REF TO list_node,
           END OF list_node.

    DATA(head_node) = NEW list_node( val = 10 next = NEW list_node( val = 20 next = NEW list_node( val = 30 ) ) ).
    out->write( |Linked List: { head_node->val } -> { head_node->next->val } -> { head_node->next->next->val }| ).

    " 5. DELETE DUPLICATES Without Sorting + Kernel CSV API (CL_CSV_WRITER) + CamelCase CALL TRANSFORMATION
    TYPES: BEGIN OF airport_tag,
             code  TYPE c LENGTH 3,
             label TYPE string,
           END OF airport_tag.
    DATA tags TYPE STANDARD TABLE OF airport_tag WITH KEY code.
    tags = VALUE #(
      ( code = 'SQ' label = \`Singapore, Changi\` )
      ( code = 'LH' label = \`Frankfurt "Hub"\` )
      ( code = 'SQ' label = \`Duplicate Unsorted\` )
    ).
    DELETE DUPLICATES FROM tags COMPARING code.

    FINAL(csv_writer) = cl_csv_writer=>new( separator = ',' header = abap_true ).
    csv_writer->write_table( tags ).
    out->write( data = csv_writer->get_csv( ) name = 'CL_CSV_WRITER Output (Unsorted Deduped)' ).

    DATA json_output TYPE string.
    CALL TRANSFORMATION id
      OPTIONS name_handling = \`lower_camel_case\`
      SOURCE invoice_data = invoice
      RESULT JSON json_output.
    out->write( data = json_output name = 'CALL TRANSFORMATION id (lower_camel_case)' ).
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
    DATA carrier_filter TYPE RANGE OF /dmo/carrier_id.
    carrier_filter = VALUE #(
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
        WHERE carrier_id IN @carrier_filter
    )
    SELECT FROM +converted
      FIELDS carrier_id,
             connection_id,
             price_eur,
             ROW_NUMBER( ) OVER( PARTITION BY carrier_id ORDER BY price_eur DESCENDING ) AS rank_in_airline,
             SUM( price_eur ) OVER( PARTITION BY carrier_id ) AS airline_eur_total
      ORDER BY carrier_id ASCENDING, rank_in_airline ASCENDING
      INTO TABLE @FINAL(analytics).

    out->write( data = analytics name = 'CTE + Window Functions + FX Conversion (EUR)' ).

    FINAL(run_uuid) = cl_system_uuid=>create_uuid_c36_static( ).
    FINAL(top_row_json) = /ui2/cl_json=>serialize(
      data        = analytics[ 1 ]
      pretty_name = /ui2/cl_json=>pretty_mode-camel_case ).

    out->write( |Run UUID: { run_uuid }| ).
    out->write( |Top Row JSON: { top_row_json }| ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'rap-composition-and-draft',
    title: 'Managed RAP Composition & Draft (Travel → Booking)',
    category: 'Full-Stack RAP',
    summary:
      'Parent–child `composition [0..*] of ZI_RAP_Booking`, `CREATE BY \\_Booking` with `%cid_ref`, `READ BY \\_Booking ... LINK`, and Managed Draft (`Edit` → `Prepare` → `Activate`).',
    tags: ['RAP', 'Composition', 'Draft', 'EML', 'CREATE BY'],
    defaultActiveFile: 'zcl_run_comp_draft.clas.abap',
    files: [
      {
        name: 'zi_rap_travel_cd.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Travel Root with Booking Composition'
define root view entity ZI_RAP_Travel_CD
  as select from /dmo/travel
  composition [0..*] of ZI_RAP_Booking_CD as _Booking
{
  key travel_id      as TravelId,
      agency_id      as AgencyId,
      customer_id    as CustomerId,
      begin_date     as BeginDate,
      end_date       as EndDate,
      total_price    as TotalPrice,
      currency_code  as CurrencyCode,
      description    as Description,
      overall_status as OverallStatus,
      _Booking
}
`,
      },
      {
        name: 'zi_rap_booking_cd.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Booking Child Entity'
define view entity ZI_RAP_Booking_CD
  as select from /dmo/booking
  association to parent ZI_RAP_Travel_CD as _Travel
    on $projection.TravelId = _Travel.TravelId
{
  key travel_id      as TravelId,
  key booking_id     as BookingId,
      booking_date   as BookingDate,
      customer_id    as CustomerId,
      carrier_id     as CarrierId,
      connection_id  as ConnectionId,
      flight_date    as FlightDate,
      flight_price   as FlightPrice,
      currency_code  as CurrencyCode,
      booking_status as BookingStatus,
      _Travel
}
`,
      },
      {
        name: 'zi_rap_travel_cd.bdef.asbdef',
        content: `managed implementation in class zbp_i_rap_travel_cd unique;
strict ( 2 );
with draft;

define behavior for ZI_RAP_Travel_CD alias Travel
persistent table /dmo/travel
draft table zrap_d_travel
lock master total etag BeginDate
authorization master ( instance )
{
  create;
  update;
  delete;
  field ( readonly, numbering : managed ) TravelId;
  determination setInitialStatus on modify { create; }
  validation validateDates on save { create; update; field BeginDate, EndDate; }
  draft action Edit;
  draft action Activate optimized;
  draft action Discard;
  draft action Resume;
  draft determine action Prepare
  {
    validation validateDates;
  }
  association _Booking { create; }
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

define behavior for ZI_RAP_Booking_CD alias Booking
persistent table /dmo/booking
draft table zrap_d_booking
lock dependent by _Travel
authorization dependent by _Travel
{
  update;
  delete;
  field ( readonly ) TravelId;
  field ( readonly, numbering : managed ) BookingId;
  determination setBookingStatus on modify { create; }
  association _Travel;
  mapping for /dmo/booking
  {
    TravelId      = travel_id;
    BookingId     = booking_id;
    BookingDate   = booking_date;
    CustomerId    = customer_id;
    CarrierId     = carrier_id;
    ConnectionId  = connection_id;
    FlightDate    = flight_date;
    FlightPrice   = flight_price;
    CurrencyCode  = currency_code;
    BookingStatus = booking_status;
  }
}
`,
      },
      {
        name: 'zbp_i_rap_travel_cd.clas.abap',
        content: `CLASS lhc_travel DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS setInitialStatus FOR DETERMINE ON MODIFY
      IMPORTING keys FOR Travel~setInitialStatus.
    METHODS setBookingStatus FOR DETERMINE ON MODIFY
      IMPORTING keys FOR Booking~setBookingStatus.
    METHODS validateDates FOR VALIDATE ON SAVE
      IMPORTING keys FOR Travel~validateDates.
ENDCLASS.

CLASS lhc_travel IMPLEMENTATION.
  METHOD setInitialStatus.
    MODIFY ENTITIES OF ZI_RAP_Travel_CD IN LOCAL MODE
      ENTITY Travel
      UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = 'O' ) ).
  ENDMETHOD.

  METHOD setBookingStatus.
    MODIFY ENTITIES OF ZI_RAP_Travel_CD IN LOCAL MODE
      ENTITY Booking
      UPDATE FIELDS ( BookingStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky BookingStatus = 'N' ) ).
  ENDMETHOD.

  METHOD validateDates.
    READ ENTITIES OF ZI_RAP_Travel_CD IN LOCAL MODE
      ENTITY Travel
      FIELDS ( BeginDate EndDate )
      WITH CORRESPONDING #( keys )
      RESULT FINAL(travels).

    LOOP AT travels INTO FINAL(travel).
      IF travel-EndDate < travel-BeginDate.
        APPEND VALUE #( %tky = travel-%tky %fail = \`END_BEFORE_BEGIN\` ) TO failed-travel.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zcl_run_comp_draft.clas.abap',
        content: `CLASS zcl_run_comp_draft DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_run_comp_draft IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " 1. Create Parent Travel + 2 Child Bookings via CREATE BY \\_Booking (%cid_ref)
    DATA bookings_to_create TYPE TABLE FOR CREATE ZI_RAP_Travel_CD\\_Booking.
    bookings_to_create = VALUE #( (
      %cid_ref = 'NEW_TRV'
      %target  = VALUE #(
        ( %cid = 'B1' BookingDate = '20270501' CustomerId = '000001' CarrierId = 'LH' ConnectionId = '0400' FlightDate = '20270601' FlightPrice = '640.00' CurrencyCode = 'EUR' )
        ( %cid = 'B2' BookingDate = '20270501' CustomerId = '000001' CarrierId = 'SQ' ConnectionId = '0001' FlightDate = '20270605' FlightPrice = '980.00' CurrencyCode = 'EUR' )
      )
    ) ).

    MODIFY ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
        CREATE FIELDS ( AgencyId CustomerId BeginDate EndDate TotalPrice CurrencyCode Description )
        WITH VALUE #( ( %cid = 'NEW_TRV' AgencyId = '070001' CustomerId = '000001' BeginDate = '20270601' EndDate = '20270610' TotalPrice = '1620.00' CurrencyCode = 'EUR' Description = \`Multi-Leg Composed Trip\` ) )
        CREATE BY \\_Booking FROM bookings_to_create
      MAPPED FINAL(mapped_entities).

    FINAL(travel_id) = mapped_entities-travel[ 1 ]-TravelId.
    COMMIT ENTITIES.

    " 2. Read child Bookings via Association + LINK table
    DATA booking_links TYPE TABLE FOR READ LINK ZI_RAP_Travel_CD\\_Booking.
    READ ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel BY \\_Booking
      ALL FIELDS WITH VALUE #( ( TravelId = travel_id ) )
      RESULT FINAL(bookings)
      LINK booking_links.

    out->write( data = bookings name = |Bookings Created via Composition (Links={ lines( booking_links ) })| ).

    " 3. Managed Draft Lifecycle: Edit -> Modify Draft -> Prepare -> Activate -> Commit!
    MODIFY ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
      EXECUTE Edit FROM VALUE #( ( TravelId = travel_id ) )
      MAPPED FINAL(edit_mapped).

    FINAL(draft_key) = edit_mapped-travel[ 1 ]-%tky.
    MODIFY ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
      UPDATE FIELDS ( Description )
      WITH VALUE #( ( %tky = draft_key Description = \`Activated from Managed Draft!\` ) ).

    MODIFY ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
      EXECUTE Prepare FROM VALUE #( ( %tky = draft_key ) )
      FAILED FINAL(prepare_failed).

    MODIFY ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
      EXECUTE Activate FROM VALUE #( ( %tky = draft_key ) )
      FAILED FINAL(activate_failed).
    COMMIT ENTITIES.

    READ ENTITIES OF ZI_RAP_Travel_CD
      ENTITY Travel
      ALL FIELDS WITH VALUE #( ( TravelId = travel_id ) )
      RESULT FINAL(active_travels).
    out->write( data = active_travels name = 'Final Active Travel After Draft Activation' ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'rap100-travel-app',
    title: 'RAP100 Workshop: Fiori Travel App (Full Solution — Ex 1–9)',
    category: 'Full-Stack RAP',
    summary:
      'Complete RAP100 Travel Processing App: custom DDIC table, subquery data generator, Root & Projection CDS + DDLX UI annotations, Managed Draft + Early Numbering + Determinations + Validations + Deduct Discount / Copy Travel + Dynamic Feature Control + ABAP Unit Test Doubles + Interactive Fiori Elements Preview.',
    tags: ['RAP100', 'Fiori Preview', 'Draft', 'DDLX', 'Early Numbering', 'Feature Control'],
    defaultActiveFile: 'zrap100_c_traveltp.ddlx.asddlxs',
    openFioriOnLoad: true,
    files: [
      {
        name: 'zrap100_atrav.tabl.abap',
        content: `@EndUserText.label : 'RAP100 Travel Database Table'
@AbapCatalog.tableCategory : #TRANSPARENT
define table zrap100_atrav {
  key client            : abap.clnt not null;
  key travel_id         : /dmo/travel_id not null;
  agency_id             : /dmo/agency_id;
  customer_id           : /dmo/customer_id;
  begin_date            : /dmo/begin_date;
  end_date              : /dmo/end_date;
  @Semantics.amount.currencyCode : 'zrap100_atrav.currency_code'
  booking_fee           : /dmo/booking_fee;
  @Semantics.amount.currencyCode : 'zrap100_atrav.currency_code'
  total_price           : /dmo/total_price;
  currency_code         : /dmo/currency_code;
  description           : /dmo/description;
  overall_status        : /dmo/overall_status;
  attachment            : /dmo/attachment;
  mime_type             : /dmo/mime_type;
  file_name             : /dmo/filename;
  created_by            : abp_creation_user;
  created_at            : abp_creation_tstmpl;
  local_last_changed_by : abp_locinst_lastchange_user;
  local_last_changed_at : abp_locinst_lastchange_tstmpl;
  last_changed_at       : abp_lastchange_tstmpl;
}
`,
      },
      {
        name: 'zrap100_r_traveltp.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'RAP100 Root Travel BO'
define root view entity ZRAP100_R_TRAVELTP
  as select from zrap100_atrav as Travel
  association [0..1] to /DMO/I_Agency            as _Agency        on $projection.AgencyID = _Agency.AgencyID
  association [0..1] to /DMO/I_Customer          as _Customer      on $projection.CustomerID = _Customer.CustomerID
  association [1..1] to /DMO/I_Overall_Status_VH as _OverallStatus on $projection.OverallStatus = _OverallStatus.OverallStatus
  association [0..1] to I_Currency               as _Currency      on $projection.CurrencyCode = _Currency.Currency
{
  key travel_id             as TravelID,
      agency_id             as AgencyID,
      customer_id           as CustomerID,
      begin_date            as BeginDate,
      end_date              as EndDate,
      @Semantics.amount.currencyCode: 'CurrencyCode'
      booking_fee           as BookingFee,
      @Semantics.amount.currencyCode: 'CurrencyCode'
      total_price           as TotalPrice,
      currency_code         as CurrencyCode,
      description           as Description,
      overall_status        as OverallStatus,
      @Semantics.largeObject: { mimeType: 'MimeType',
                                fileName: 'FileName',
                                acceptableMimeTypes: ['image/png', 'image/jpeg'],
                                contentDispositionPreference: #ATTACHMENT }
      attachment            as Attachment,
      @Semantics.mimeType: true
      mime_type             as MimeType,
      file_name             as FileName,
      created_by            as CreatedBy,
      created_at            as CreatedAt,
      local_last_changed_by as LocalLastChangedBy,
      local_last_changed_at as LocalLastChangedAt,
      last_changed_at       as LastChangedAt,
      _Customer,
      _Agency,
      _OverallStatus,
      _Currency
}
`,
      },
      {
        name: 'zrap100_c_traveltp.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@Metadata.allowExtensions: true
@EndUserText.label: 'Travel Processing App (RAP100)'
@Search.searchable: true
@ObjectModel.semanticKey: ['TravelID']
define root view entity ZRAP100_C_TRAVELTP
  provider contract transactional_query
  as projection on ZRAP100_R_TRAVELTP
{
  @Search.defaultSearchElement: true
  key TravelID,

  @Search.defaultSearchElement: true
  @ObjectModel.text.element: ['AgencyName']
  @Consumption.valueHelpDefinition: [{ entity : {name: '/DMO/I_Agency_StdVH', element: 'AgencyID' }, useForValidation: true }]
  AgencyID,
  _Agency.Name as AgencyName,

  @Search.defaultSearchElement: true
  @ObjectModel.text.element: ['CustomerName']
  @Consumption.valueHelpDefinition: [{ entity : {name: '/DMO/I_Customer_StdVH', element: 'CustomerID' }, useForValidation: true }]
  CustomerID,
  _Customer.LastName as CustomerName,

  BeginDate,
  EndDate,
  BookingFee,
  TotalPrice,

  @Consumption.valueHelpDefinition: [{ entity: {name: 'I_CurrencyStdVH', element: 'Currency' }, useForValidation: true }]
  CurrencyCode,
  Description,

  @ObjectModel.text.element: ['OverallStatusText']
  @Consumption.valueHelpDefinition: [{ entity: {name: '/DMO/I_Overall_Status_VH', element: 'OverallStatus' }, useForValidation: true }]
  OverallStatus,
  _OverallStatus._Text.Text as OverallStatusText : localized,

  Attachment,
  MimeType,
  FileName,
  LocalLastChangedAt
}
`,
      },
      {
        name: 'zrap100_c_traveltp.ddlx.asddlxs',
        content: `@Metadata.layer: #CUSTOMER
@UI: {
  headerInfo: {
    typeName: 'Travel',
    typeNamePlural: 'Travels',
    imageUrl: 'Attachment',
    description: { type: #STANDARD, value: 'TravelID' }
  }
}
annotate view ZRAP100_C_TRAVELTP with
{
  @UI.facet: [ {
    id: 'idIdentification',
    type: #IDENTIFICATION_REFERENCE,
    label: 'Travel',
    position: 10
  } ]

  @UI: {
    lineItem:       [ { position: 10, importance: #HIGH } ],
    identification: [ { position: 10 } ],
    selectionField: [ { position: 10 } ]
  }
  TravelID;

  @UI: {
    lineItem:       [ { position: 20, importance: #HIGH } ],
    identification: [ { position: 20 } ],
    selectionField: [ { position: 20 } ]
  }
  AgencyID;

  @UI: {
    lineItem:       [ { position: 30, importance: #HIGH } ],
    identification: [ { position: 30 } ],
    selectionField: [ { position: 30 } ]
  }
  CustomerID;

  @UI: {
    lineItem:       [ { position: 40, importance: #MEDIUM } ],
    identification: [ { position: 40 } ]
  }
  BeginDate;

  @UI: {
    lineItem:       [ { position: 50, importance: #MEDIUM } ],
    identification: [ { position: 50 } ]
  }
  EndDate;

  @UI.identification: [ { position: 60 } ]
  BookingFee;

  @UI: {
    lineItem:       [ { position: 70, importance: #MEDIUM } ],
    identification: [ { position: 70 } ]
  }
  TotalPrice;

  @UI.identification: [ { position: 80 } ]
  CurrencyCode;

  @UI.identification: [ { position: 90 } ]
  Description;

  @UI: {
    lineItem:       [ { position: 100, importance: #HIGH },
                      { type: #FOR_ACTION, dataAction: 'copyTravel', label: 'Copy Travel' },
                      { type: #FOR_ACTION, dataAction: 'acceptTravel', label: 'Accept Travel' },
                      { type: #FOR_ACTION, dataAction: 'rejectTravel', label: 'Reject Travel' } ],
    identification: [ { position: 100 },
                      { type: #FOR_ACTION, dataAction: 'deductDiscount', label: 'Deduct Discount' },
                      { type: #FOR_ACTION, dataAction: 'acceptTravel', label: 'Accept Travel' },
                      { type: #FOR_ACTION, dataAction: 'rejectTravel', label: 'Reject Travel' } ],
    textArrangement: #TEXT_ONLY
  }
  OverallStatus;

  @UI.identification: [ { position: 110 } ]
  Attachment;

  @UI.hidden: true
  MimeType;

  @UI.hidden: true
  FileName;

  @UI.hidden: true
  LocalLastChangedAt;
}
`,
      },
      {
        name: 'zrap100_r_traveltp.bdef.asbdef',
        content: `managed implementation in class zrap100_bp_traveltp unique;
strict ( 2 );
with draft;

define behavior for ZRAP100_R_TRAVELTP alias Travel
persistent table zrap100_atrav
draft table zrap100_dtrav
etag master LocalLastChangedAt
lock master total etag LastChangedAt
authorization master ( global )
early numbering
{
  field ( readonly ) TravelID, CreatedAt, CreatedBy, LastChangedAt, LocalLastChangedAt, LocalLastChangedBy;
  field ( mandatory ) CustomerID, BeginDate, EndDate;

  create;
  update ( features : instance );
  delete ( features : instance );

  determination setStatusToOpen on modify { create; }
  validation validateCustomer on save { create; field CustomerID; }
  validation validateDates on save { create; field BeginDate, EndDate; }

  action ( features : instance ) deductDiscount parameter /dmo/a_travel_discount result [1] $self;
  factory action copyTravel [1];
  action ( features : instance ) acceptTravel result [1] $self;
  action ( features : instance ) rejectTravel result [1] $self;

  draft action ( features : instance ) Edit;
  draft action Activate optimized;
  draft action Discard;
  draft action Resume;
  draft determine action Prepare
  {
    validation validateCustomer;
    validation validateDates;
  }

  mapping for zrap100_atrav
  {
    TravelID           = travel_id;
    AgencyID           = agency_id;
    CustomerID         = customer_id;
    BeginDate          = begin_date;
    EndDate            = end_date;
    BookingFee         = booking_fee;
    TotalPrice         = total_price;
    CurrencyCode       = currency_code;
    Description        = description;
    OverallStatus      = overall_status;
    Attachment         = attachment;
    MimeType           = mime_type;
    FileName           = file_name;
    CreatedBy          = created_by;
    CreatedAt          = created_at;
    LocalLastChangedBy = local_last_changed_by;
    LocalLastChangedAt = local_last_changed_at;
    LastChangedAt      = last_changed_at;
  }
}
`,
      },
      {
        name: 'zrap100_c_traveltp.bdef.asbdef',
        content: `projection;
strict ( 2 );
use draft;

define behavior for ZRAP100_C_TRAVELTP alias Travel
use etag
{
  use create;
  use update;
  use delete;

  use action Edit;
  use action Activate;
  use action Discard;
  use action Resume;
  use action Prepare;
  use action deductDiscount;
  use action copyTravel;
  use action acceptTravel;
  use action rejectTravel;
}
`,
      },
      {
        name: 'zrap100_ui_travel.srvd.srvdsrv',
        content: `@EndUserText.label: 'RAP100 Travel Processing OData V4 UI Service'
define service ZRAP100_UI_TRAVEL {
  expose ZRAP100_C_TRAVELTP as Travel;
}
`,
      },
      {
        name: 'zrap100_bp_traveltp.clas.abap',
        content: `CLASS lhc_travel DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    CONSTANTS:
      BEGIN OF travel_status,
        open     TYPE c LENGTH 1 VALUE 'O',
        accepted TYPE c LENGTH 1 VALUE 'A',
        rejected TYPE c LENGTH 1 VALUE 'X',
      END OF travel_status.

    METHODS:
      get_global_authorizations FOR GLOBAL AUTHORIZATION
        IMPORTING REQUEST requested_authorizations FOR Travel RESULT result,
      earlynumbering_create FOR NUMBERING
        IMPORTING entities FOR CREATE Travel,
      setStatusToOpen FOR DETERMINE ON MODIFY
        IMPORTING keys FOR Travel~setStatusToOpen,
      validateCustomer FOR VALIDATE ON SAVE
        IMPORTING keys FOR Travel~validateCustomer,
      validateDates FOR VALIDATE ON SAVE
        IMPORTING keys FOR Travel~validateDates,
      deductDiscount FOR MODIFY
        IMPORTING keys FOR ACTION Travel~deductDiscount RESULT result,
      copyTravel FOR MODIFY
        IMPORTING keys FOR ACTION Travel~copyTravel,
      acceptTravel FOR MODIFY
        IMPORTING keys FOR ACTION Travel~acceptTravel RESULT result,
      rejectTravel FOR MODIFY
        IMPORTING keys FOR ACTION Travel~rejectTravel RESULT result,
      get_instance_features FOR INSTANCE FEATURES
        IMPORTING keys REQUEST requested_features FOR Travel RESULT result.
ENDCLASS.

CLASS lhc_travel IMPLEMENTATION.
  METHOD get_global_authorizations.
  ENDMETHOD.

  METHOD earlynumbering_create.
    DATA:
      entity        TYPE STRUCTURE FOR CREATE ZRAP100_R_TRAVELTP,
      travel_id_max TYPE /dmo/travel_id.

    LOOP AT entities INTO entity WHERE TravelID IS NOT INITIAL.
      APPEND CORRESPONDING #( entity ) TO mapped-travel.
    ENDLOOP.

    DATA(entities_wo_travelid) = entities.
    DELETE entities_wo_travelid WHERE TravelID IS NOT INITIAL.

    SELECT SINGLE FROM zrap100_atrav FIELDS MAX( travel_id ) AS travelID INTO @travel_id_max.
    SELECT SINGLE FROM zrap100_dtrav FIELDS MAX( travelid ) INTO @DATA(max_travelid_draft).
    IF max_travelid_draft > travel_id_max.
      travel_id_max = max_travelid_draft.
    ENDIF.

    LOOP AT entities_wo_travelid INTO entity.
      travel_id_max += 1.
      entity-TravelID = travel_id_max.
      APPEND VALUE #( %cid      = entity-%cid
                      %key      = entity-%key
                      %is_draft = entity-%is_draft ) TO mapped-travel.
    ENDLOOP.
  ENDMETHOD.

  METHOD setStatusToOpen.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel FIELDS ( OverallStatus ) WITH CORRESPONDING #( keys )
      RESULT DATA(travels).

    DELETE travels WHERE OverallStatus IS NOT INITIAL.
    CHECK travels IS NOT INITIAL.

    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel
        UPDATE SET FIELDS
        WITH VALUE #( FOR travel IN travels ( %tky = travel-%tky OverallStatus = travel_status-open ) )
      REPORTED DATA(update_reported).

    reported = CORRESPONDING #( DEEP update_reported ).
  ENDMETHOD.

  METHOD validateCustomer.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel FIELDS ( CustomerID ) WITH CORRESPONDING #( keys )
      RESULT DATA(travels).

    DATA customers TYPE SORTED TABLE OF /dmo/customer WITH UNIQUE KEY customer_id.
    customers = CORRESPONDING #( travels DISCARDING DUPLICATES MAPPING customer_id = customerID EXCEPT * ).
    DELETE customers WHERE customer_id IS INITIAL.
    IF customers IS NOT INITIAL.
      SELECT FROM /dmo/customer FIELDS customer_id
        FOR ALL ENTRIES IN @customers
        WHERE customer_id = @customers-customer_id
        INTO TABLE @DATA(valid_customers).
    ENDIF.

    LOOP AT travels INTO DATA(travel).
      APPEND VALUE #( %tky        = travel-%tky
                      %state_area = 'VALIDATE_CUSTOMER' ) TO reported-travel.
      IF travel-CustomerID IS INITIAL.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #( %tky = travel-%tky
                        %state_area = 'VALIDATE_CUSTOMER'
                        %msg = NEW /dmo/cm_flight_messages(
                                 textid   = /dmo/cm_flight_messages=>enter_customer_id
                                 severity = if_abap_behv_message=>severity-error )
                        %element-CustomerID = if_abap_behv=>mk-on ) TO reported-travel.
      ELSEIF NOT line_exists( valid_customers[ customer_id = travel-CustomerID ] ).
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #( %tky = travel-%tky
                        %state_area = 'VALIDATE_CUSTOMER'
                        %msg = NEW /dmo/cm_flight_messages(
                                 customer_id = travel-CustomerID
                                 textid      = /dmo/cm_flight_messages=>customer_unkown
                                 severity    = if_abap_behv_message=>severity-error )
                        %element-CustomerID = if_abap_behv=>mk-on ) TO reported-travel.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD validateDates.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel FIELDS ( BeginDate EndDate TravelID ) WITH CORRESPONDING #( keys )
      RESULT DATA(travels).

    LOOP AT travels INTO DATA(travel).
      APPEND VALUE #( %tky        = travel-%tky
                      %state_area = 'VALIDATE_DATES' ) TO reported-travel.
      IF travel-BeginDate IS INITIAL.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #( %tky = travel-%tky
                        %state_area = 'VALIDATE_DATES'
                        %msg = NEW /dmo/cm_flight_messages(
                                 textid   = /dmo/cm_flight_messages=>enter_begin_date
                                 severity = if_abap_behv_message=>severity-error )
                        %element-BeginDate = if_abap_behv=>mk-on ) TO reported-travel.
      ENDIF.
      IF travel-EndDate IS INITIAL.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #( %tky = travel-%tky
                        %state_area = 'VALIDATE_DATES'
                        %msg = NEW /dmo/cm_flight_messages(
                                 textid   = /dmo/cm_flight_messages=>enter_end_date
                                 severity = if_abap_behv_message=>severity-error )
                        %element-EndDate = if_abap_behv=>mk-on ) TO reported-travel.
      ENDIF.
      IF travel-EndDate < travel-BeginDate AND travel-BeginDate IS NOT INITIAL AND travel-EndDate IS NOT INITIAL.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #( %tky = travel-%tky
                        %state_area = 'VALIDATE_DATES'
                        %msg = NEW /dmo/cm_flight_messages(
                                 textid     = /dmo/cm_flight_messages=>begin_date_bef_end_date
                                 begin_date = travel-BeginDate
                                 end_date   = travel-EndDate
                                 severity   = if_abap_behv_message=>severity-error )
                        %element-BeginDate = if_abap_behv=>mk-on
                        %element-EndDate   = if_abap_behv=>mk-on ) TO reported-travel.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD deductDiscount.
    DATA travels_for_update TYPE TABLE FOR UPDATE ZRAP100_R_TRAVELTP.
    DATA(keys_with_valid_discount) = keys.

    LOOP AT keys_with_valid_discount ASSIGNING FIELD-SYMBOL(<k>)
      WHERE %param-discount_percent IS INITIAL OR %param-discount_percent > 100 OR %param-discount_percent <= 0.
      APPEND VALUE #( %tky = <k>-%tky ) TO failed-travel.
      APPEND VALUE #( %tky = <k>-%tky
                      %msg = NEW /dmo/cm_flight_messages(
                               textid   = /dmo/cm_flight_messages=>discount_invalid
                               severity = if_abap_behv_message=>severity-error )
                      %element-BookingFee        = if_abap_behv=>mk-on
                      %op-%action-deductDiscount = if_abap_behv=>mk-on ) TO reported-travel.
      DELETE keys_with_valid_discount.
    ENDLOOP.

    CHECK keys_with_valid_discount IS NOT INITIAL.

    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel FIELDS ( BookingFee ) WITH CORRESPONDING #( keys_with_valid_discount )
      RESULT DATA(travels).

    LOOP AT travels ASSIGNING FIELD-SYMBOL(<travel>).
      DATA percentage TYPE decfloat16.
      DATA(discount_percent) = keys_with_valid_discount[ KEY draft %tky = <travel>-%tky ]-%param-discount_percent.
      percentage = discount_percent / 100.
      DATA(reduced_fee) = <travel>-BookingFee * ( 1 - percentage ).
      APPEND VALUE #( %tky = <travel>-%tky BookingFee = reduced_fee ) TO travels_for_update.
    ENDLOOP.

    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( BookingFee ) WITH travels_for_update.

    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( travels )
      RESULT DATA(travels_with_discount).

    result = VALUE #( FOR travel IN travels_with_discount ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.

  METHOD copyTravel.
    DATA travels TYPE TABLE FOR CREATE zrap100_r_traveltp\\travel.

    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT DATA(travel_read_result)
      FAILED failed.

    LOOP AT travel_read_result ASSIGNING FIELD-SYMBOL(<travel>).
      APPEND VALUE #( %cid      = keys[ KEY entity %key = <travel>-%key ]-%cid
                      %is_draft = keys[ KEY entity %key = <travel>-%key ]-%param-%is_draft
                      %data     = CORRESPONDING #( <travel> EXCEPT TravelID ) )
        TO travels ASSIGNING FIELD-SYMBOL(<new_travel>).
      <new_travel>-BeginDate     = cl_abap_context_info=>get_system_date( ).
      <new_travel>-EndDate       = cl_abap_context_info=>get_system_date( ) + 30.
      <new_travel>-OverallStatus = travel_status-open.
    ENDLOOP.

    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel
      CREATE FIELDS ( AgencyID CustomerID BeginDate EndDate BookingFee
                      TotalPrice CurrencyCode OverallStatus Description )
      WITH travels
      MAPPED DATA(mapped_create).

    mapped-travel = mapped_create-travel.
  ENDMETHOD.

  METHOD acceptTravel.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = travel_status-accepted ) )
      FAILED failed REPORTED reported.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT DATA(travels).
    result = VALUE #( FOR travel IN travels ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.

  METHOD rejectTravel.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = travel_status-rejected ) )
      FAILED failed REPORTED reported.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT DATA(travels).
    result = VALUE #( FOR travel IN travels ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.

  METHOD get_instance_features.
    READ ENTITIES OF ZRAP100_R_TRAVELTP IN LOCAL MODE
      ENTITY Travel FIELDS ( TravelID OverallStatus ) WITH CORRESPONDING #( keys )
      RESULT DATA(travels)
      FAILED failed.

    result = VALUE #( FOR travel IN travels (
      %tky                   = travel-%tky
      %features-%update      = COND #( WHEN travel-OverallStatus = travel_status-accepted
                                       THEN if_abap_behv=>fc-o-disabled ELSE if_abap_behv=>fc-o-enabled )
      %features-%delete      = COND #( WHEN travel-OverallStatus = travel_status-open
                                       THEN if_abap_behv=>fc-o-enabled ELSE if_abap_behv=>fc-o-disabled )
      %action-Edit           = COND #( WHEN travel-OverallStatus = travel_status-accepted
                                       THEN if_abap_behv=>fc-o-disabled ELSE if_abap_behv=>fc-o-enabled )
      %action-acceptTravel   = COND #( WHEN travel-OverallStatus = travel_status-accepted
                                       THEN if_abap_behv=>fc-o-disabled ELSE if_abap_behv=>fc-o-enabled )
      %action-rejectTravel   = COND #( WHEN travel-OverallStatus = travel_status-rejected
                                       THEN if_abap_behv=>fc-o-disabled ELSE if_abap_behv=>fc-o-enabled )
      %action-deductDiscount = COND #( WHEN travel-OverallStatus = travel_status-open
                                       THEN if_abap_behv=>fc-o-enabled ELSE if_abap_behv=>fc-o-disabled )
    ) ).
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zcl_rap100_gen_data.clas.abap',
        content: `CLASS zcl_rap100_gen_data DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_rap100_gen_data IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    DATA:
      attachment TYPE /dmo/attachment,
      file_name  TYPE /dmo/filename,
      mime_type  TYPE /dmo/mime_type.

    DELETE FROM zrap100_atrav.
    INSERT zrap100_atrav FROM (
      SELECT FROM /dmo/travel AS travel
        FIELDS
          travel~travel_id     AS travel_id,
          travel~agency_id     AS agency_id,
          travel~customer_id   AS customer_id,
          travel~begin_date    AS begin_date,
          travel~end_date      AS end_date,
          travel~booking_fee   AS booking_fee,
          travel~total_price   AS total_price,
          travel~currency_code AS currency_code,
          travel~description   AS description,
          CASE travel~status
            WHEN 'N' THEN 'O'
            WHEN 'P' THEN 'O'
            WHEN 'B' THEN 'A'
            ELSE 'X'
          END                  AS overall_status,
          @attachment          AS attachment,
          @mime_type           AS mime_type,
          @file_name           AS file_name,
          travel~createdby     AS created_by,
          travel~createdat     AS created_at,
          travel~lastchangedby AS last_changed_by,
          travel~lastchangedat AS last_changed_at,
          travel~lastchangedat AS local_last_changed_at
        ORDER BY travel_id UP TO 10 ROWS
    ).
    COMMIT WORK.
    out->write( |[RAP100] Seeded { sy-dbcnt } demo rows into ZRAP100_ATRAV. Open Fiori Preview!| ).
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zrap100_tc_travel_eml.clas.abap',
        content: `CLASS zrap100_tc_travel_eml DEFINITION PUBLIC FINAL CREATE PUBLIC
  FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.
  PRIVATE SECTION.
    CLASS-DATA:
      cds_test_environment TYPE REF TO if_cds_test_environment,
      sql_test_environment TYPE REF TO if_osql_test_environment,
      begin_date           TYPE /dmo/begin_date,
      end_date             TYPE /dmo/end_date,
      agency_mock_data     TYPE STANDARD TABLE OF /dmo/agency,
      customer_mock_data   TYPE STANDARD TABLE OF /dmo/customer.
    CLASS-METHODS:
      class_setup,
      class_teardown.
    METHODS:
      setup,
      teardown,
      create_with_action FOR TESTING RAISING cx_static_check.
ENDCLASS.

CLASS zrap100_tc_travel_eml IMPLEMENTATION.
  METHOD class_setup.
    cds_test_environment = cl_cds_test_environment=>create_for_multiple_cds(
      i_for_entities = VALUE #( ( i_for_entity = 'ZRAP100_R_TRAVELTP' ) ) ).
    sql_test_environment = cl_osql_test_environment=>create(
      i_dependency_list = VALUE #( ( '/DMO/AGENCY' ) ( '/DMO/CUSTOMER' ) ) ).
    begin_date = cl_abap_context_info=>get_system_date( ) + 10.
    end_date   = cl_abap_context_info=>get_system_date( ) + 30.
    agency_mock_data   = VALUE #( ( agency_id = '070041' name = 'Agency 070041' ) ).
    customer_mock_data = VALUE #( ( customer_id = '000093' last_name = 'Customer 000093' ) ).
  ENDMETHOD.

  METHOD class_teardown.
    cds_test_environment->destroy( ).
    sql_test_environment->destroy( ).
  ENDMETHOD.

  METHOD setup.
    cds_test_environment->clear_doubles( ).
    sql_test_environment->clear_doubles( ).
    sql_test_environment->insert_test_data( agency_mock_data ).
    sql_test_environment->insert_test_data( customer_mock_data ).
  ENDMETHOD.

  METHOD teardown.
    ROLLBACK ENTITIES.
  ENDMETHOD.

  METHOD create_with_action.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        CREATE FIELDS ( AgencyID CustomerID BeginDate EndDate Description TotalPrice BookingFee CurrencyCode )
        WITH VALUE #( ( %cid         = 'ROOT1'
                        AgencyID     = agency_mock_data[ 1 ]-agency_id
                        CustomerID   = customer_mock_data[ 1 ]-customer_id
                        BeginDate    = begin_date
                        EndDate      = end_date
                        Description  = 'RAP100 Unit Test Travel'
                        TotalPrice   = '1100'
                        BookingFee   = '20'
                        CurrencyCode = 'EUR' ) )
      ENTITY Travel
        EXECUTE acceptTravel FROM VALUE #( ( %cid_ref = 'ROOT1' ) )
      ENTITY Travel
        EXECUTE deductDiscount FROM VALUE #( ( %cid_ref = 'ROOT1' %param-discount_percent = '20' ) )
      MAPPED   DATA(mapped)
      FAILED   DATA(failed)
      REPORTED DATA(reported).

    cl_abap_unit_assert=>assert_initial( msg = 'failed' act = failed ).
    cl_abap_unit_assert=>assert_not_initial( msg = 'mapped-travel' act = mapped-travel ).

    COMMIT ENTITIES RESPONSES FAILED DATA(commit_failed) REPORTED DATA(commit_reported).
    cl_abap_unit_assert=>assert_initial( msg = 'commit_failed' act = commit_failed ).

    SELECT * FROM ZRAP100_R_TRAVELTP INTO TABLE @DATA(persisted_travels).
    cl_abap_unit_assert=>assert_equals( msg = 'overall status' exp = 'A' act = persisted_travels[ 1 ]-OverallStatus ).
    cl_abap_unit_assert=>assert_equals( msg = 'discounted booking_fee' exp = '16' act = persisted_travels[ 1 ]-BookingFee ).
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zrap100_cl_eml.clas.abap',
        content: `CLASS zrap100_cl_eml DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
  PRIVATE SECTION.
    CONSTANTS:
      is_draft  TYPE if_abap_behv=>t_xflag VALUE if_abap_behv=>mk-on,
      is_active TYPE if_abap_behv=>t_xflag VALUE if_abap_behv=>mk-off.

    CLASS-DATA:
      travel_id      TYPE /dmo/travel_id,
      instance_state TYPE if_abap_behv=>t_xflag,
      console_output TYPE REF TO if_oo_adt_classrun_out.

    METHODS:
      read_travel,
      update_travel,
      create_travel,
      delete_travel,
      activate_travel_draft,
      discard_travel_draft.
ENDCLASS.

CLASS zrap100_cl_eml IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " Exercise 9: External EML Playground
    " READ: 1 | UPDATE: 2 | CREATE: 3 | DELETE: 4 | ACTIVATE draft: 5 | DISCARD draft: 6
    console_output = out.
    DATA(execute) = 1.

    IF execute = 1.
      travel_id      = '00000001'.
      instance_state = is_active.
      read_travel( ).
    ENDIF.

    IF execute = 2.
      travel_id      = '00000002'.
      instance_state = is_active.
      update_travel( ).
    ENDIF.

    IF execute = 3.
      instance_state = is_active.
      create_travel( ).
    ENDIF.

    IF execute = 4.
      travel_id      = '00000007'.
      instance_state = is_active.
      delete_travel( ).
    ENDIF.

    IF execute = 5.
      travel_id      = '00000007'.
      activate_travel_draft( ).
    ENDIF.

    IF execute = 6.
      travel_id      = '00000007'.
      discard_travel_draft( ).
    ENDIF.
  ENDMETHOD.

  METHOD read_travel.
    DATA travels TYPE TABLE FOR READ IMPORT ZRAP100_R_TRAVELTP.
    travels = VALUE #( ( TravelID = travel_id %is_draft = instance_state ) ).

    READ ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        ALL FIELDS
        WITH travels
      RESULT DATA(travels_read)
      FAILED DATA(failed)
      REPORTED DATA(reported).

    console_output->write( |Exercise 9.2: READ Travel BO instance ({ travel_id })| ).
    console_output->write( travels_read ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed read = { failed-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.

  METHOD update_travel.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        UPDATE FIELDS ( Description )
        WITH VALUE #( ( %is_draft   = instance_state
                        TravelID    = travel_id
                        Description = |Vacation { cl_abap_context_info=>get_system_time( ) }| ) )
      FAILED DATA(failed)
      REPORTED DATA(reported).

    COMMIT ENTITIES
      RESPONSE OF ZRAP100_R_TRAVELTP
      FAILED DATA(failed_commit)
      REPORTED DATA(reported_commit).

    console_output->write( |Exercise 9.3: UPDATE TravelID = { travel_id }| ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed update = { failed-travel[ 1 ]-%fail-cause }| ).
    ELSEIF failed_commit IS NOT INITIAL.
      console_output->write( |- Cause for failed commit = { failed_commit-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.

  METHOD create_travel.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        CREATE FIELDS ( CustomerID AgencyID BeginDate EndDate Description )
        WITH VALUE #( ( %cid        = 'create_travel'
                        %is_draft   = instance_state
                        CustomerID  = '15'
                        AgencyID    = '070042'
                        BeginDate   = cl_abap_context_info=>get_system_date( )
                        EndDate     = cl_abap_context_info=>get_system_date( ) + 10
                        Description = |ABAP DevDays { cl_abap_context_info=>get_system_time( ) }| ) )
      MAPPED DATA(mapped)
      FAILED DATA(failed)
      REPORTED DATA(reported).

    COMMIT ENTITIES
      RESPONSE OF ZRAP100_R_TRAVELTP
      FAILED DATA(failed_commit)
      REPORTED DATA(reported_commit).

    console_output->write( |Exercise 9.4: CREATE new Travel BO instance| ).
    console_output->write( mapped-travel ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed create = { failed-travel[ 1 ]-%fail-cause }| ).
    ELSEIF failed_commit IS NOT INITIAL.
      console_output->write( |- Cause for failed commit = { failed_commit-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.

  METHOD delete_travel.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        DELETE FROM VALUE #( ( TravelID = travel_id %is_draft = instance_state ) )
      FAILED DATA(failed)
      REPORTED DATA(reported).

    COMMIT ENTITIES
      RESPONSE OF ZRAP100_R_TRAVELTP
      FAILED DATA(failed_commit)
      REPORTED DATA(reported_commit).

    console_output->write( |Exercise 9.5: DELETE TravelID = { travel_id }| ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed delete = { failed-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.

  METHOD activate_travel_draft.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        EXECUTE Activate FROM VALUE #( ( %cid = 'activate_draft_travel' %key-TravelID = travel_id ) )
      MAPPED DATA(mapped)
      FAILED DATA(failed)
      REPORTED DATA(reported).

    COMMIT ENTITIES
      RESPONSE OF ZRAP100_R_TRAVELTP
      FAILED DATA(failed_commit)
      REPORTED DATA(reported_commit).

    console_output->write( |Exercise 9.6: ACTIVATE draft TravelID = { travel_id }| ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed activate = { failed-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.

  METHOD discard_travel_draft.
    MODIFY ENTITIES OF ZRAP100_R_TRAVELTP
      ENTITY Travel
        EXECUTE Discard FROM VALUE #( ( %key-TravelID = travel_id ) )
      MAPPED DATA(mapped)
      FAILED DATA(failed)
      REPORTED DATA(reported).

    COMMIT ENTITIES
      RESPONSE OF ZRAP100_R_TRAVELTP
      FAILED DATA(failed_commit)
      REPORTED DATA(reported_commit).

    console_output->write( |Exercise 9.7: DISCARD draft TravelID = { travel_id }| ).
    IF failed IS NOT INITIAL.
      console_output->write( |- Cause for failed discard = { failed-travel[ 1 ]-%fail-cause }| ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'rap-odata-v4-service',
    title: 'Published RAP OData V4 Service (CDS + BDEF + SRVD + DCL)',
    category: 'Full-Stack RAP',
    summary:
      'Publish a Managed RAP Travel BO as a live OData V4 service with CSDL $metadata, CRUD, acceptTravel bound action, and CDS DCL row-level authorization.',
    tags: ['OData V4', 'SRVD', 'DCL', 'RAP', 'Service Binding'],
    defaultActiveFile: 'zui_travel_o4.srvd.srvdsrv',
    publishOnLoad: true,
    files: [
      {
        name: 'zi_rap_travel_o4.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #CHECK
@EndUserText.label: 'Managed RAP Travel OData V4 BO'
define root view entity ZI_RAP_Travel_O4
  as select from /dmo/travel as Travel
  association [0..1] to /dmo/customer as _Customer
    on $projection.CustomerId = _Customer.customer_id
{
  key Travel.travel_id      as TravelId,
      Travel.agency_id      as AgencyId,
      Travel.customer_id    as CustomerId,
      _Customer.last_name   as CustomerName,
      Travel.begin_date     as BeginDate,
      Travel.end_date       as EndDate,
      Travel.booking_fee    as BookingFee,
      Travel.total_price    as TotalPrice,
      Travel.currency_code  as CurrencyCode,
      Travel.description    as Description,
      Travel.overall_status as OverallStatus,
      _Customer
}
`,
      },
      {
        name: 'zi_rap_travel_o4.bdef.asbdef',
        content: `managed implementation in class zbp_i_rap_travel_o4 unique;
strict ( 2 );

define behavior for ZI_RAP_Travel_O4 alias Travel
persistent table /dmo/travel
lock master
authorization master ( instance )
{
  create;
  update;
  delete;

  field ( readonly, numbering : managed ) TravelId;

  action acceptTravel result [1] $self;
  action rejectTravel result [1] $self;

  determination setInitialStatus on modify { create; }
  validation validateDates on save { create; update; field BeginDate, EndDate; }

  mapping for /dmo/travel
  {
    TravelId      = travel_id;
    AgencyId      = agency_id;
    CustomerId    = customer_id;
    BeginDate     = begin_date;
    EndDate       = end_date;
    BookingFee    = booking_fee;
    TotalPrice    = total_price;
    CurrencyCode  = currency_code;
    Description   = description;
    OverallStatus = overall_status;
  }
}
`,
      },
      {
        name: 'zbp_i_rap_travel_o4.clas.abap',
        content: `CLASS lhc_travel DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS setInitialStatus FOR DETERMINE ON MODIFY
      IMPORTING keys FOR Travel~setInitialStatus.
    METHODS validateDates FOR VALIDATE ON SAVE
      IMPORTING keys FOR Travel~validateDates.
    METHODS acceptTravel FOR MODIFY
      IMPORTING keys FOR ACTION Travel~acceptTravel RESULT result.
    METHODS rejectTravel FOR MODIFY
      IMPORTING keys FOR ACTION Travel~rejectTravel RESULT result.
ENDCLASS.

CLASS lhc_travel IMPLEMENTATION.
  METHOD setInitialStatus.
    READ ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel FIELDS ( OverallStatus ) WITH CORRESPONDING #( keys )
      RESULT FINAL(travels).

    MODIFY ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR travel IN travels WHERE ( OverallStatus IS INITIAL )
                    ( %tky = travel-%tky OverallStatus = 'O' ) ).
  ENDMETHOD.

  METHOD validateDates.
    READ ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel FIELDS ( BeginDate EndDate ) WITH CORRESPONDING #( keys )
      RESULT FINAL(travels).

    LOOP AT travels INTO FINAL(travel).
      IF travel-EndDate < travel-BeginDate.
        APPEND VALUE #( %tky = travel-%tky ) TO failed-travel.
        APPEND VALUE #(
          %tky = travel-%tky
          %msg = new_message_with_text( text = \`EndDate must not precede BeginDate\` )
        ) TO reported-travel.
      ENDIF.
    ENDLOOP.
  ENDMETHOD.

  METHOD acceptTravel.
    MODIFY ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = 'A' ) ).

    READ ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT FINAL(updated_travels).
    result = VALUE #( FOR travel IN updated_travels ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.

  METHOD rejectTravel.
    MODIFY ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel UPDATE FIELDS ( OverallStatus )
      WITH VALUE #( FOR key IN keys ( %tky = key-%tky OverallStatus = 'X' ) ).

    READ ENTITIES OF ZI_RAP_Travel_O4 IN LOCAL MODE
      ENTITY Travel ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT FINAL(updated_travels).
    result = VALUE #( FOR travel IN updated_travels ( %tky = travel-%tky %param = travel ) ).
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zi_rap_travel_o4.dcls.asdcls',
        content: `@EndUserText.label: 'DCL Access Control for Travel OData V4 Service'
@MappingRole: true
define role ZI_RAP_Travel_O4 {
  grant select on ZI_RAP_Travel_O4
    where OverallStatus = 'A'
       or ( AgencyId ) = aspect pfcg_auth( ZAGENCY, AGENCY, ACTVT = '03' );
}
`,
      },
      {
        name: 'zui_travel_o4.srvd.srvdsrv',
        content: `@EndUserText.label: 'Travel Processing OData V4 UI Service'
define service ZUI_Travel_O4 {
  expose ZI_RAP_Travel_O4 as Travel;
  expose /DMO/I_Customer  as Customer;
}
`,
      },
    ],
  },
  {
    id: 'abap-http-service',
    title: 'ABAP Cloud HTTP Service (IF_HTTP_SERVICE_EXTENSION)',
    category: 'Full-Stack RAP',
    summary:
      'Build and test a live ICM HTTP handler implementing IF_HTTP_SERVICE_EXTENSION serving JSON from /DMO/FLIGHT with query filtering.',
    tags: ['ICM', 'HTTP', 'IF_HTTP_SERVICE_EXTENSION', 'JSON', 'REST'],
    defaultActiveFile: 'zcl_flight_http_api.clas.abap',
    publishOnLoad: true,
    files: [
      {
        name: 'zcl_flight_http_api.clas.abap',
        content: `CLASS zcl_flight_http_api DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_http_service_extension.
ENDCLASS.

CLASS zcl_flight_http_api IMPLEMENTATION.
  METHOD if_http_service_extension~handle_request.
    FINAL(http_method) = request->get_method( ).
    FINAL(uri_path)    = request->get_uri_path( ).
    FINAL(carrier_id)  = to_upper( request->get_form_field( \`carrier\` ) ).

    response->set_header_field( i_name = \`Content-Type\` i_value = \`application/json\` ).

    IF http_method = \`GET\`.
      IF carrier_id IS NOT INITIAL.
        SELECT FROM /dmo/flight
          FIELDS carrier_id, connection_id, flight_date, price, currency_code, seats_occupied, seats_max
          WHERE carrier_id = @carrier_id
          ORDER BY flight_date ASCENDING
          INTO TABLE @FINAL(filtered_flights).
        response->set_status( i_code = 200 i_reason = \`OK\` ).
        response->set_text( /ui2/cl_json=>serialize( data = filtered_flights pretty_name = /ui2/cl_json=>pretty_mode-camel_case ) ).
      ELSE.
        SELECT FROM /dmo/flight
          FIELDS carrier_id, connection_id, flight_date, price, currency_code
          ORDER BY price ASCENDING
          INTO TABLE @FINAL(all_flights)
          UP TO 10 ROWS.
        response->set_status( i_code = 200 i_reason = \`OK\` ).
        response->set_text( /ui2/cl_json=>serialize( data = all_flights pretty_name = /ui2/cl_json=>pretty_mode-camel_case ) ).
      ENDIF.
    ELSE.
      response->set_status( i_code = 405 i_reason = \`Method Not Allowed\` ).
      response->set_text( |\\{"error":"Unsupported method { http_method } on { uri_path }"\\}| ).
    ENDIF.
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'xco-cloud-library-tour',
    title: 'XCO Cloud Library Tour (XCO_CP, TIME, JSON & Introspection)',
    category: 'Modern ABAP Syntax',
    summary:
      'Fluent ABAP Cloud XCO standard library tour: XCO_CP=>STRING pipelines, XCO_CP=>UUID formats (C32/C36/C22), XCO_CP=>SY->DATE & XCO_CP_TIME ISO-8601 formatting, XCO_CP_JSON camelCase round-trip, and XCO_CP_ABAP introspection.',
    tags: ['XCO_CP', 'XCO_CP_TIME', 'XCO_CP_JSON', 'UUID', 'Clean Core'],
    files: [
      {
        name: 'zcl_xco_cloud_tour.clas.abap',
        content: `CLASS zcl_xco_cloud_tour DEFINITION
  PUBLIC
  FINAL
  CREATE PUBLIC.

  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_xco_cloud_tour IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    " 1. XCO_CP=>STRING fluent string transformations
    FINAL(cleaned) = xco_cp=>string( \`abap_cloud_xco\` )->to_upper_case( )->prepend( \`SAP-\` )->append( \`-2026\` )->value.
    FINAL(parts) = xco_cp=>string( cleaned )->split( \`-\` ).
    out->write( |1. XCO_CP=>STRING: { cleaned } ({ lines( parts ) } segments)| ).

    " 2. XCO_CP=>UUID in C36, C32, and compact C22 Base64URL formats
    FINAL(uuid_obj) = xco_cp=>uuid( ).
    FINAL(uuid_c36) = uuid_obj->as( xco_cp_uuid=>format->c36 )->value.
    FINAL(uuid_c22) = uuid_obj->as( xco_cp_uuid=>format->c22 )->value.
    out->write( |2. XCO_CP=>UUID: C36={ uuid_c36 } \\| C22={ uuid_c22 }| ).

    " 3. XCO_CP=>SY->DATE & XCO_CP=>SY->TIME (XCO_CP_DATE / XCO_CP_TIME ISO-8601)
    FINAL(iso_date) = xco_cp=>sy->date( )->as( xco_cp_date=>format->iso_8601_extended ).
    FINAL(iso_time) = xco_cp=>sy->time( )->as( xco_cp_time=>format->iso_8601_extended ).
    out->write( |3. XCO_CP_TIME / DATE: { iso_date }T{ iso_time }Z| ).

    " 4. XCO_CP_JSON fluent serializer & parser with camelCase name transformations
    TYPES: BEGIN OF flight_summary_type,
             carrier_id     TYPE c LENGTH 3,
             airline_name   TYPE string,
             average_price  TYPE p LENGTH 10 DECIMALS 2,
             currency_code  TYPE c LENGTH 3,
           END OF flight_summary_type.

    FINAL(flight_summary) = VALUE flight_summary_type(
      carrier_id    = 'LH'
      airline_name  = \`Lufthansa\`
      average_price = '842.50'
      currency_code = 'EUR' ).

    FINAL(json_payload) = xco_cp_json=>data->from_abap( flight_summary )->apply(
      VALUE #( ( xco_cp_json=>transformation->underscore_to_camel_case ) )
    )->to_string( ).
    out->write( data = json_payload name = '4. XCO_CP_JSON Serialized (camelCase)' ).

    DATA roundtrip TYPE flight_summary_type.
    xco_cp_json=>data->from_string( json_payload )->apply(
      VALUE #( ( xco_cp_json=>transformation->camel_case_to_underscore ) )
    )->write_to( REF #( roundtrip ) ).
    out->write( data = roundtrip name = '5. XCO_CP_JSON Deserialized Back to ABAP Struct' ).

    " 6. ABAP Class & Structure Introspection (XCO_CP_ABAP + RTTI)
    FINAL(class_exists) = xco_cp_abap=>class( \`ZCL_XCO_CLOUD_TOUR\` )->exists( ).
    FINAL(struct_descr) = CAST cl_abap_structdescr( cl_abap_typedescr=>describe_by_data( roundtrip ) ).
    FINAL(components)   = struct_descr->get_components( ).
    out->write( |6. XCO_CP_ABAP exists={ class_exists }; RTTI found { lines( components ) } struct components| ).
  ENDMETHOD.
ENDCLASS.
`,
      },
    ],
  },
  {
    id: 'cds-table-entity-rap-functions',
    title: 'CDS Table Entity, DEFINE TYPE & RAP Functions + Deep Insert',
    category: 'Full-Stack RAP',
    summary:
      'Modern ABAP Cloud CDS Table Entities (`DEFINE ROOT TABLE ENTITY`), CDS Enum/Struct `DEFINE TYPE`, RAP `function` / `static function` / `static action`, parent-child composition, and OData V4 Deep Insert!',
    tags: ['Table Entity', 'DEFINE TYPE', 'RAP Functions', 'Static Action', 'Deep Insert', 'OData V4'],
    defaultActiveFile: 'zte_order.ddls.asddls',
    publishOnLoad: true,
    files: [
      {
        name: 'zty_order_types.ddls.asddls',
        content: `define type ZTY_ORD_STATUS : abap.char(1) enum {
  New      = initial;
  Open     = 'O';
  Approved = 'A';
  Closed   = 'C';
}

define type ZTY_ORD_QTY : abap.int4;

define type ZTY_ORD_SUMMARY {
  order_count : abap.int4;
  note        : abap.char(40);
}
`,
      },
      {
        name: 'zte_order.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'CDS Root Table Entity: Sales Order'
define root table entity ZTE_ORDER {
  key order_id      : abap.char(10) not null;
      customer_name : abap.char(40);
      @Semantics.quantity.unitOfMeasure: 'unit_code'
      quantity      : ZTY_ORD_QTY;
      unit_code     : abap.unit(3);
      @Semantics.amount.currencyCode: 'currency_code'
      total_amount  : abap.curr(12,2);
      currency_code : abap.cuky;
      status        : ZTY_ORD_STATUS;
      _Item         : composition of many ZTE_ORDER_ITEM;
}
`,
      },
      {
        name: 'zte_order_item.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'CDS Child Table Entity: Order Item'
define table entity ZTE_ORDER_ITEM {
  key order_id   : abap.char(10) not null;
  key item_no    : abap.char(4) not null;
      product    : abap.char(40);
      @Semantics.quantity.unitOfMeasure: 'unit_code'
      item_qty   : ZTY_ORD_QTY;
      unit_code  : abap.unit(3);
      item_price : abap.curr(12,2);
      _Order     : association to parent ZTE_ORDER
        on $projection.order_id = _Order.order_id;
}
`,
      },
      {
        name: 'za_order_pct.ddls.asddls',
        content: `@EndUserText.label: 'Discount Percentage Parameter'
define abstract entity ZA_ORDER_PCT {
  pct : abap.int4;
}
`,
      },
      {
        name: 'za_order_calc.ddls.asddls',
        content: `@EndUserText.label: 'Order Calculation Result'
define abstract entity ZA_ORDER_CALC {
  amount : abap.int4;
  note   : abap.char(40);
}
`,
      },
      {
        name: 'zi_order_te.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Order BO over CDS Table Entity'
@Search.searchable: true
define root view entity ZI_ORDER_TE
  as select from ZTE_ORDER
  composition [0..*] of ZI_ORDER_ITEM_TE as _Item
{
  @Search.defaultSearchElement: true
  key order_id      as OrderId,
  @Search.defaultSearchElement: true
      customer_name as CustomerName,
      @Semantics.quantity.unitOfMeasure: 'UnitCode'
      quantity      as Quantity,
      unit_code     as UnitCode,
      @Semantics.amount.currencyCode: 'CurrencyCode'
      total_amount  as TotalAmount,
      currency_code as CurrencyCode,
      status        as Status,
      _Item
}
`,
      },
      {
        name: 'zi_order_item_te.ddls.asddls',
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED
@EndUserText.label: 'Order Item Child View'
define view entity ZI_ORDER_ITEM_TE
  as select from ZTE_ORDER_ITEM
  association to parent ZI_ORDER_TE as _Order
    on $projection.OrderId = _Order.OrderId
{
  key order_id   as OrderId,
  key item_no    as ItemNo,
      product    as Product,
      @Semantics.quantity.unitOfMeasure: 'UnitCode'
      item_qty   as ItemQty,
      unit_code  as UnitCode,
      item_price as ItemPrice,
      _Order
}
`,
      },
      {
        name: 'zi_order_te.bdef.asbdef',
        content: `managed implementation in class zbp_i_order_te unique;
strict ( 2 );

define behavior for ZI_ORDER_TE alias Order
persistent table zte_order
lock master
authorization master ( global )
{
  create;
  update;
  delete;

  action approveOrder result [1] $self;
  static action ( authorization : none ) markAllOpen result [1] ZA_ORDER_CALC;
  function calcDiscount parameter ZA_ORDER_PCT result [1] ZA_ORDER_CALC;
  static function getOrderSummary result [1] ZA_ORDER_CALC;

  association _Item { create; }

  mapping for zte_order
  {
    OrderId      = order_id;
    CustomerName = customer_name;
    Quantity     = quantity;
    UnitCode     = unit_code;
    TotalAmount  = total_amount;
    CurrencyCode = currency_code;
    Status       = status;
  }
}

define behavior for ZI_ORDER_ITEM_TE alias Item
persistent table zte_order_item
lock dependent by _Order
authorization dependent by _Order
{
  update;
  delete;
  field ( readonly ) OrderId;
  association _Order;

  mapping for zte_order_item
  {
    OrderId   = order_id;
    ItemNo    = item_no;
    Product   = product;
    ItemQty   = item_qty;
    UnitCode  = unit_code;
    ItemPrice = item_price;
  }
}
`,
      },
      {
        name: 'zbp_i_order_te.clas.abap',
        content: `CLASS zbp_i_order_te DEFINITION PUBLIC ABSTRACT FINAL FOR BEHAVIOR OF zi_order_te.
ENDCLASS.

CLASS zbp_i_order_te IMPLEMENTATION.
ENDCLASS.

CLASS lhc_order DEFINITION INHERITING FROM cl_abap_behavior_handler.
  PRIVATE SECTION.
    METHODS get_global_authorizations FOR GLOBAL AUTHORIZATION
      IMPORTING REQUEST requested_authorizations FOR Order RESULT result.
    METHODS approveOrder FOR MODIFY
      IMPORTING keys FOR ACTION Order~approveOrder RESULT result.
    METHODS markAllOpen FOR MODIFY
      IMPORTING keys FOR ACTION Order~markAllOpen RESULT result.
    METHODS calcDiscount FOR READ
      IMPORTING keys FOR FUNCTION Order~calcDiscount RESULT result.
    METHODS getOrderSummary FOR FUNCTION
      IMPORTING keys FOR Order~getOrderSummary RESULT result.
ENDCLASS.

CLASS lhc_order IMPLEMENTATION.
  METHOD get_global_authorizations.
  ENDMETHOD.

  METHOD approveOrder.
    MODIFY ENTITIES OF zi_order_te IN LOCAL MODE
      ENTITY Order UPDATE FIELDS ( Status )
      WITH VALUE #( FOR key_entry IN keys ( %tky = key_entry-%tky Status = 'A' ) ).

    READ ENTITIES OF zi_order_te IN LOCAL MODE
      ENTITY Order ALL FIELDS WITH CORRESPONDING #( keys )
      RESULT FINAL(orders).

    result = VALUE #( FOR order_row IN orders ( %tky = order_row-%tky %param = order_row ) ).
  ENDMETHOD.

  METHOD markAllOpen.
    UPDATE zte_order SET status = 'O'.
    FINAL(updated_count) = sy-dbcnt.
    APPEND VALUE #( %param = VALUE #( amount = updated_count note = \`All orders marked Open\` ) ) TO result.
  ENDMETHOD.

  METHOD calcDiscount.
    READ ENTITIES OF zi_order_te IN LOCAL MODE
      ENTITY Order FIELDS ( TotalAmount ) WITH CORRESPONDING #( keys )
      RESULT FINAL(orders).
    LOOP AT keys INTO FINAL(key_entry).
      READ TABLE orders INTO FINAL(order_row) WITH KEY OrderId = key_entry-OrderId.
      FINAL(discount_amount) = CONV i( order_row-TotalAmount * key_entry-%param-pct / 100 ).
      APPEND VALUE #( %tky = key_entry-%tky
                      %param = VALUE #( amount = discount_amount note = |Discount { key_entry-%param-pct }%| ) ) TO result.
    ENDLOOP.
  ENDMETHOD.

  METHOD getOrderSummary.
    SELECT order_id FROM zte_order INTO TABLE @FINAL(order_ids).
    APPEND VALUE #( %param = VALUE #( amount = lines( order_ids ) note = \`Active Table Entity Orders\` ) ) TO result.
  ENDMETHOD.
ENDCLASS.
`,
      },
      {
        name: 'zui_order_te_o4.srvd.srvdsrv',
        content: `@EndUserText.label: 'CDS Table Entity & RAP Functions OData V4 Service'
define service ZUI_Order_TE_O4 {
  expose ZI_ORDER_TE      as Orders;
  expose ZI_ORDER_ITEM_TE as OrderItems;
}
`,
      },
      {
        name: 'zcl_order_te_seed.clas.abap',
        content: `CLASS zcl_order_te_seed DEFINITION PUBLIC FINAL CREATE PUBLIC.
  PUBLIC SECTION.
    INTERFACES if_oo_adt_classrun.
ENDCLASS.

CLASS zcl_order_te_seed IMPLEMENTATION.
  METHOD if_oo_adt_classrun~main.
    DELETE FROM zte_order.
    DELETE FROM zte_order_item.

    DATA orders TYPE STANDARD TABLE OF zte_order WITH EMPTY KEY.
    orders = VALUE #(
      ( order_id = 'ORD-1001' customer_name = 'Acme Cloud GmbH' quantity = 5 unit_code = 'EA' total_amount = '2500.00' currency_code = 'EUR' status = 'O' )
      ( order_id = 'ORD-1002' customer_name = 'Horizon Travel AG' quantity = 12 unit_code = 'EA' total_amount = '4800.00' currency_code = 'EUR' status = 'A' )
    ).
    INSERT zte_order FROM TABLE @orders.

    DATA items TYPE STANDARD TABLE OF zte_order_item WITH EMPTY KEY.
    items = VALUE #(
      ( order_id = 'ORD-1001' item_no = '0010' product = 'BTP ABAP Runtime Seat' item_qty = 5 unit_code = 'EA' item_price = '500.00' )
      ( order_id = 'ORD-1002' item_no = '0010' product = 'Fiori Launchpad Pack' item_qty = 12 unit_code = 'EA' item_price = '400.00' )
    ).
    INSERT zte_order_item FROM TABLE @items.

    READ ENTITIES OF zi_order_te
      ENTITY Order EXECUTE getOrderSummary FROM VALUE #( ( ) )
      RESULT FINAL(summary_rows).

    out->write( |Seeded { lines( orders ) } Orders & { lines( items ) } Items into CDS Table Entities.| ).
    out->write( |RAP Static Function getOrderSummary: { summary_rows[ 1 ]-%param-amount } ({ summary_rows[ 1 ]-%param-note })| ).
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
DATA total TYPE i VALUE 10.
ADD 32 TO total.
MOVE total TO DATA(final_total).
WRITE final_total.
`,
      },
    ],
  },
];

export type ArtifactKind =
  | 'class'
  | 'http'
  | 'unit'
  | 'tabl'
  | 'table_entity'
  | 'cds'
  | 'cds_type'
  | 'ddlx'
  | 'bdef'
  | 'srvd'
  | 'srvb'
  | 'dcl'
  | 'dtel'
  | 'doma'
  | 'stru'
  | 'msag'
  | 'scratchpad';

export function buildNewArtifactFile(kind: ArtifactKind, rawName: string): SourceFile {
  const clean = rawName
    .trim()
    .replace(/\.[a-z.]+$/i, '')
    .replace(/[^a-zA-Z0-9_/]/g, '_') || 'z_custom';
  const low = clean.toLowerCase();
  const up = clean.toUpperCase();

  switch (kind) {
    case 'class':
      return {
        name: `${low}.clas.abap`,
        content: `CLASS ${low} DEFINITION\n  PUBLIC\n  FINAL\n  CREATE PUBLIC.\n\n  PUBLIC SECTION.\n    INTERFACES if_oo_adt_classrun.\nENDCLASS.\n\nCLASS ${low} IMPLEMENTATION.\n  METHOD if_oo_adt_classrun~main.\n    out->write( \`Hello from ${low}!\` ).\n  ENDMETHOD.\nENDCLASS.\n`,
      };
    case 'http':
      return {
        name: `${low}.clas.abap`,
        content: `CLASS ${low} DEFINITION\n  PUBLIC\n  FINAL\n  CREATE PUBLIC.\n\n  PUBLIC SECTION.\n    INTERFACES if_http_service_extension.\nENDCLASS.\n\nCLASS ${low} IMPLEMENTATION.\n  METHOD if_http_service_extension~handle_request.\n    response->set_status( i_code = 200 i_reason = \`OK\` ).\n    response->set_header_field( i_name = \`Content-Type\` i_value = \`application/json\` ).\n    response->set_text( |\\{"service":"${low}","path":"{ request->get_uri_path( ) }"\\}| ).\n  ENDMETHOD.\nENDCLASS.\n`,
      };
    case 'unit':
      return {
        name: `${low}.clas.abap`,
        content: `CLASS ${low} DEFINITION FOR TESTING RISK LEVEL HARMLESS DURATION SHORT.\n  PRIVATE SECTION.\n    METHODS test_first FOR TESTING.\nENDCLASS.\n\nCLASS ${low} IMPLEMENTATION.\n  METHOD test_first.\n    cl_abap_unit_assert=>assert_equals( act = 2 + 2 exp = 4 ).\n  ENDMETHOD.\nENDCLASS.\n`,
      };
    case 'tabl':
      return {
        name: `${low}.tabl.abap`,
        content: `@EndUserText.label : '${clean}'\n@AbapCatalog.tableCategory : #TRANSPARENT\ndefine table ${low} {\n  key client   : abap.clnt not null;\n  key id       : abap.numc(8) not null;\n  description  : abap.char(120);\n  amount       : abap.curr(16,2);\n  currency     : abap.cuky;\n}\n`,
      };
    case 'table_entity':
      return {
        name: `${low}.ddls.asddls`,
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED\n@EndUserText.label: '${clean}'\ndefine root table entity ${up} {\n  key id          : abap.char(10) not null;\n      description : abap.char(80);\n      amount      : abap.curr(12,2);\n      currency    : abap.cuky;\n}\n`,
      };
    case 'cds':
      return {
        name: `${low}.ddls.asddls`,
        content: `@AccessControl.authorizationCheck: #NOT_REQUIRED\n@EndUserText.label: '${clean}'\ndefine view entity ${clean}\n  as select from /dmo/flight\n{\n  key carrier_id    as CarrierId,\n  key connection_id as ConnectionId,\n      flight_date   as FlightDate,\n      price         as Price,\n      currency_code as CurrencyCode\n}\n`,
      };
    case 'cds_type':
      return {
        name: `${low}.ddls.asddls`,
        content: `@EndUserText.label: '${clean} Enumerated Type'\ndefine type ${up} : abap.char(1) enum {\n  Open     = initial;\n  Approved = 'A';\n  Rejected = 'X';\n}\n\n@EndUserText.label: '${clean} Structured Type'\ndefine type ${up}_STRUCT {\n  code   : ${up};\n  label  : abap.char(40);\n}\n`,
      };
    case 'ddlx':
      return {
        name: `${low}.ddlx.asddlxs`,
        content: `@Metadata.layer: #CUSTOMER\n@UI: {\n  headerInfo: {\n    typeName: 'Item',\n    typeNamePlural: 'Items'\n  }\n}\nannotate view ${clean} with\n{\n  @UI.facet: [ { id: 'idMain', type: #IDENTIFICATION_REFERENCE, label: 'General', position: 10 } ]\n  @UI: { lineItem: [ { position: 10 } ], identification: [ { position: 10 } ] }\n  TravelID;\n}\n`,
      };
    case 'bdef':
      return {
        name: `${low}.bdef.asbdef`,
        content: `managed implementation in class zbp_${low} unique;\nstrict ( 2 );\n\ndefine behavior for ${clean} alias Entity\npersistent table /dmo/travel\nlock master\n{\n  create;\n  update;\n  delete;\n}\n`,
      };
    case 'srvd':
      return {
        name: `${low}.srvd.srvdsrv`,
        content: `@EndUserText.label: 'OData V4 Service ${clean}'\ndefine service ${clean} {\n  expose /DMO/I_Travel_U as Travel;\n}\n`,
      };
    case 'srvb':
      return {
        name: `${low}.srvb.json`,
        content: `${JSON.stringify(
          {
            formatVersion: '1',
            header: {
              description: `${clean} OData V4 Service Binding`,
              originalLanguage: 'en',
              abapLanguageVersion: 'cloudDevelopment',
            },
            bindingType: 'odataV4Ui',
            services: [
              {
                serviceDefinition: up,
                version: '0001',
              },
            ],
          },
          null,
          2
        )}\n`,
      };
    case 'dcl':
      return {
        name: `${low}.dcls.asdcls`,
        content: `@EndUserText.label: 'Access Control for ${clean}'\n@MappingRole: true\ndefine role ${clean} {\n  grant select on ${clean}\n    where true;\n}\n`,
      };
    case 'dtel':
      return {
        name: `${low}.dtel.json`,
        content: `${JSON.stringify(
          {
            formatVersion: '1',
            header: {
              description: `${clean} Data Element`,
              originalLanguage: 'en',
              abapLanguageVersion: 'cloudDevelopment',
            },
            dataType: {
              typeKind: 'predefinedAbapType',
              dataType: 'CHAR',
              length: 40,
            },
            fieldLabels: {
              short: up.slice(0, 10),
              medium: clean,
              long: clean,
              heading: clean,
            },
          },
          null,
          2
        )}\n`,
      };
    case 'doma':
      return {
        name: `${low}.doma.json`,
        content: `${JSON.stringify(
          {
            formatVersion: '1',
            header: {
              description: `${clean} Domain`,
              originalLanguage: 'en',
              abapLanguageVersion: 'cloudDevelopment',
            },
            format: {
              dataType: 'CHAR',
              length: 10,
            },
            outputInformation: {
              length: 10,
            },
            valueInformation: {
              fixedValues: [
                { fixedValue: 'O', description: 'Open' },
                { fixedValue: 'A', description: 'Approved' },
              ],
            },
          },
          null,
          2
        )}\n`,
      };
    case 'stru':
      return {
        name: `${low}.stru.abap`,
        content: `@EndUserText.label : '${clean}'\n@AbapCatalog.enhancement.category : #NOT_EXTENSIBLE\ndefine structure ${low} {\n  id          : abap.numc(8);\n  description : abap.char(80);\n  amount      : abap.curr(12,2);\n  currency    : abap.cuky;\n}\n`,
      };
    case 'msag':
      return {
        name: `${low}.msag.json`,
        content: `${JSON.stringify(
          {
            formatVersion: '1',
            header: {
              description: `${clean} Message Class`,
              originalLanguage: 'en',
              abapLanguageVersion: 'cloudDevelopment',
            },
            messages: [
              {
                number: '001',
                text: 'Validation failed for &1: &2',
                selfexplanatory: true,
              },
              {
                number: '002',
                text: 'Record &1 successfully processed.',
                selfexplanatory: true,
              },
            ],
          },
          null,
          2
        )}\n`,
      };
    case 'scratchpad':
      return {
        name: `${low}.abap`,
        content: `FINAL(greeting) = |Hello from ${low}!|.\nout->write( greeting ).\n`,
      };
  }
}
