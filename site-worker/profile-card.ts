// The WebID profile document of the owner of the Solid pod.
import { site } from "../src/data/site";
import * as config from "./config";

export function profileCard() {
  const card = `@prefix foaf: <http://xmlns.com/foaf/0.1/> .
@prefix solid: <http://www.w3.org/ns/solid/terms#> .
@prefix pim: <http://www.w3.org/ns/pim/space#> .

<${site.url}/profile/card>
    a foaf:PersonalProfileDocument ;
    foaf:primaryTopic <${config.ownerWebId}> .

<${config.ownerWebId}>
    a foaf:Person ;
    foaf:name "${site.title}" ;
    foaf:homepage <${config.me}> ;
    solid:oidcIssuer <${site.url}> ;
    pim:storage <${site.url}/pod/> .
`;
  return new Response(card, { headers: { "content-type": "text/turtle; charset=utf-8" } });
}
