/**
 * Synthetic NOTAMs in real ICAO Annex 15 / US Domestic formats. Identifiers,
 * coordinates and times are invented for testing and must not be used for
 * flight planning.
 */

export const LHBP_RWY_CLOSED = `(A2875/26 NOTAMN
Q) LHCC/QMRLC/IV/NBO/A/000/999/4726N01915E005
A) LHBP B) 2612010600 C) 2612151800 EST
D) MON-FRI 0700-1600
E) RWY 13R/31L CLSD DUE TO MAINT WIP.
F) SFC G) 3500FT AMSL)`;

export const LHCC_UAS_POLYGON = `(A2901/26 NOTAMN
Q) LHCC/QWULW/IV/BO/W/000/012/4730N01903E003
A) LHCC B) 2612100800 C) 2612101400
E) UAS OPS WILL TAKE PLACE WI AREA: 473000N0190000E - 473100N0190600E -
472800N0190700E - 472700N0190100E - 473000N0190000E.
F) SFC G) 1200FT AMSL)`;

export const LHBP_ILS_US = `(A2950/26 NOTAMN
Q) LHCC/QICAS/I/NBO/A/000/999/4726N01915E025
A) LHBP B) 2612050000 C) PERM
E) ILS RWY 31R U/S.)`;

export const EDGG_TRA = `(B0456/26 NOTAMR B0300/26
Q) EDGG/QRTCA/IV/BO/W/000/055/5002N00834E010
A) EDGG B) 2612050800 C) 2612051600
E) TEMPO RESTRICTED AREA ED-R 999 ACTIVATED. CIRCLE RADIUS 5NM CENTRED ON 500200N0083400E.
F) GND G) FL055)`;

export const EDGG_TRA_ORIGINAL = `(B0300/26 NOTAMN
Q) EDGG/QRTCA/IV/BO/W/000/045/5002N00834E010
A) EDGG B) 2612050800 C) 2612051400
E) TEMPO RESTRICTED AREA ED-R 999 ACTIVATED.
F) GND G) FL045)`;

export const EDGG_TRA_CANCEL = `(B0500/26 NOTAMC B0456/26
Q) EDGG/QRTXX/IV/BO/W/000/055/5002N00834E010
A) EDGG B) 2612051200
E) TEMPO RESTRICTED AREA ED-R 999 CANCELLED.)`;

export const EGLL_MULTI_LOCATION = `(C1001/26 NOTAMN
Q) EGTT/QPICH/I/NBO/A/000/999/5129N00028W005
A) EGLL EGKK B) 2612011200 C) 2701011200
E) INSTRUMENT APPROACH PROCEDURE CHANGED. SEE AIP SUP 123/26.)`;

export const LHCC_FIR_WIDE = `(A3000/26 NOTAMN
Q) LHCC/QAFXX/IV/NBO/E/000/999/4710N01930E999
A) LHCC B) 2612010000 C) 2612312359
E) FLIGHT INFORMATION SERVICE FREQUENCY CHANGES WITHIN BUDAPEST FIR.)`;

export const DOMESTIC_RWY = "!DEN 12/045 DEN RWY 16L/34R CLSD 2612011200-2612022300";
export const DOMESTIC_ILS = "!JFK 12/101 JFK NAV ILS RWY 04R U/S 2612050000-2612102359EST";
export const DOMESTIC_FDC_TFR =
  "!FDC 6/4821 ZDC DC..AIRSPACE WASHINGTON DC..TEMPORARY FLIGHT RESTRICTIONS WI AN AREA DEFINED AS 3NM RADIUS OF 385300N0770200W SFC-3000FT AGL 2612151400-2612151800";
export const DOMESTIC_SCHEDULED = "!ORD 12/300 ORD TWY B CLSD DLY 0400-1000 2612010400-2612311000";

export const AFTN_FEED = `GG LHZZNAXX
121200 LHBPYNYX
${LHBP_RWY_CLOSED}

GG EDZZNAXX
121201 EDDZYNYX
${EDGG_TRA}
NNNN
${DOMESTIC_RWY}
${DOMESTIC_ILS}
`;

export const FAA_GEOJSON = {
  pageSize: 2,
  pageNum: 1,
  totalCount: 2,
  totalPages: 1,
  items: [
    {
      type: "Feature",
      properties: {
        coreNOTAMData: {
          notamEvent: { scenario: "6000" },
          notam: {
            id: "NOTAM_1_00000001",
            series: "A",
            number: "0123",
            year: "2026",
            type: "N",
            issued: "2026-11-30T10:00:00.000Z",
            affectedFIR: "KZDC",
            selectionCode: "QMRLC",
            traffic: "IV",
            purpose: "NBO",
            scope: "A",
            minimumFL: "000",
            maximumFL: "999",
            location: "DCA",
            icaoLocation: "KDCA",
            coordinates: "3851N07702W",
            radius: "005",
            effectiveStart: "2026-12-01T12:00:00.000Z",
            effectiveEnd: "2026-12-02T12:00:00.000Z",
            text: "RWY 01/19 CLSD",
            classification: "INTL",
            accountId: "DCA",
          },
          notamTranslation: [{ type: "LOCAL_FORMAT", simpleText: "!DCA 12/001 DCA RWY 01/19 CLSD 2612011200-2612021200" }],
        },
      },
      geometry: {
        type: "GeometryCollection",
        geometries: [{ type: "Point", coordinates: [-77.0377, 38.8512] }],
      },
    },
    {
      type: "Feature",
      properties: {
        coreNOTAMData: {
          notam: { id: "NOTAM_1_00000002", number: "6/4821", type: "N", classification: "FDC", accountId: "FDC" },
          notamTranslation: [
            {
              type: "ICAO",
              formattedText:
                "(A0456/26 NOTAMN\nQ) KZDC/QRTCA/IV/BO/W/000/030/3853N07702W003\nA) KZDC B) 2612151400 C) 2612151800\nE) TEMPORARY FLIGHT RESTRICTIONS.\nF) SFC G) 3000FT AGL)",
            },
          ],
        },
      },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [-77.1, 38.85],
            [-77.0, 38.85],
            [-77.0, 38.92],
            [-77.1, 38.92],
            [-77.1, 38.85],
          ],
        ],
      },
    },
  ],
};

export const AIXM_MESSAGE = `<?xml version="1.0" encoding="UTF-8"?>
<message:AIXMBasicMessage xmlns:message="http://www.aixm.aero/schema/5.1/message"
  xmlns:gml="http://www.opengis.net/gml/3.2" xmlns:aixm="http://www.aixm.aero/schema/5.1"
  xmlns:event="http://www.aixm.aero/schema/5.1/event" gml:id="M1">
  <!-- synthetic sample -->
  <message:hasMember>
    <event:Event gml:id="E1">
      <event:timeSlice>
        <event:EventTimeSlice gml:id="ETS1">
          <gml:validTime>
            <gml:TimePeriod gml:id="TP1">
              <gml:beginPosition>2026-12-10T08:00:00Z</gml:beginPosition>
              <gml:endPosition>2026-12-10T14:00:00Z</gml:endPosition>
            </gml:TimePeriod>
          </gml:validTime>
          <aixm:interpretation>BASELINE</aixm:interpretation>
          <event:encoding>DIGITAL</event:encoding>
          <event:textNOTAM>
            <event:NOTAM gml:id="N1">
              <event:series>A</event:series>
              <event:number>2902</event:number>
              <event:year>2026</event:year>
              <event:type>N</event:type>
              <event:issued>2026-12-09T09:30:00Z</event:issued>
              <event:affectedFIR>LHCC</event:affectedFIR>
              <event:selectionCode>QWULW</event:selectionCode>
              <event:traffic>IV</event:traffic>
              <event:purpose>BO</event:purpose>
              <event:scope>W</event:scope>
              <event:minimumFL>000</event:minimumFL>
              <event:maximumFL>004</event:maximumFL>
              <event:coordinates>4729N01904E</event:coordinates>
              <event:radius>001</event:radius>
              <event:location>LHCC</event:location>
              <event:text>UAS OPS &amp; CAMERA FLIGHTS WILL TAKE PLACE &lt;BVLOS&gt;.</event:text>
              <event:lowerLimit>SFC</event:lowerLimit>
              <event:upperLimit>400FT AGL</event:upperLimit>
            </event:NOTAM>
          </event:textNOTAM>
        </event:EventTimeSlice>
      </event:timeSlice>
    </event:Event>
  </message:hasMember>
  <message:hasMember>
    <aixm:Airspace gml:id="A1">
      <aixm:timeSlice>
        <aixm:AirspaceTimeSlice gml:id="ATS1">
          <aixm:geometryComponent>
            <aixm:AirspaceGeometryComponent gml:id="AGC1">
              <aixm:theAirspaceVolume>
                <aixm:AirspaceVolume gml:id="AV1">
                  <aixm:horizontalProjection>
                    <aixm:Surface gml:id="S1" srsName="urn:ogc:def:crs:EPSG::4326">
                      <gml:patches>
                        <gml:PolygonPatch>
                          <gml:exterior>
                            <gml:LinearRing>
                              <gml:posList>47.48 19.05 47.50 19.05 47.50 19.08 47.48 19.08 47.48 19.05</gml:posList>
                            </gml:LinearRing>
                          </gml:exterior>
                        </gml:PolygonPatch>
                      </gml:patches>
                    </aixm:Surface>
                  </aixm:horizontalProjection>
                </aixm:AirspaceVolume>
              </aixm:theAirspaceVolume>
            </aixm:AirspaceGeometryComponent>
          </aixm:geometryComponent>
        </aixm:AirspaceTimeSlice>
      </aixm:timeSlice>
    </aixm:Airspace>
  </message:hasMember>
</message:AIXMBasicMessage>`;

export const AIXM_CIRCLE_MESSAGE = `<message:AIXMBasicMessage xmlns:message="m" xmlns:gml="g" xmlns:event="e">
  <message:hasMember>
    <event:Event gml:id="E2">
      <event:timeSlice><event:EventTimeSlice>
        <event:textNOTAM><event:NOTAM>
          <event:series>B</event:series><event:number>17</event:number><event:year>26</event:year>
          <event:type>C</event:type>
          <event:referredSeries>B</event:referredSeries><event:referredNumber>16</event:referredNumber><event:referredYear>2026</event:referredYear>
          <event:selectionCode>RDXX</event:selectionCode>
          <event:affectedFIR>EDGG</event:affectedFIR>
          <event:location>EDGG</event:location>
          <event:effectiveStart>2612051200</event:effectiveStart>
          <event:text>DANGER AREA CANCELLED</event:text>
        </event:NOTAM></event:textNOTAM>
        <event:geometry>
          <gml:Ring><gml:curveMember><gml:Curve><gml:segments>
            <gml:CircleByCenterPoint numArc="1">
              <gml:pos srsName="urn:ogc:def:crs:OGC:1.3:CRS84">8.5 50.0</gml:pos>
              <gml:radius uom="[nmi_i]">2</gml:radius>
            </gml:CircleByCenterPoint>
          </gml:segments></gml:Curve></gml:curveMember></gml:Ring>
        </event:geometry>
      </event:EventTimeSlice></event:timeSlice>
    </event:Event>
  </message:hasMember>
</message:AIXMBasicMessage>`;
