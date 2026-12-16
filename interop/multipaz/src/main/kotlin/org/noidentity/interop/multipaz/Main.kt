// A headless wallet on the Multipaz library. It holds test documents with Multipaz's sample data,
// issued under a test IACA created here, and answers one W3C Digital Credentials request the way
// the Multipaz wallet code does: no user interface, consent is given silently. Test material only.

package org.noidentity.interop.multipaz

import java.io.File
import kotlin.system.exitProcess
import kotlin.time.Clock
import kotlin.time.Duration.Companion.days
import kotlin.time.Duration.Companion.hours
import kotlinx.coroutines.runBlocking
import kotlinx.io.bytestring.ByteString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import org.multipaz.asn1.ASN1Integer
import org.multipaz.cbor.Bstr
import org.multipaz.cbor.Cbor
import org.multipaz.cbor.DataItem
import org.multipaz.cbor.RawCbor
import org.multipaz.cbor.Tagged
import org.multipaz.cbor.buildCborMap
import org.multipaz.cbor.toDataItem
import org.multipaz.cose.Cose
import org.multipaz.cose.CoseLabel
import org.multipaz.cose.CoseNumberLabel
import org.multipaz.crypto.Algorithm
import org.multipaz.crypto.AsymmetricKey
import org.multipaz.crypto.Crypto
import org.multipaz.crypto.EcCurve
import org.multipaz.crypto.EcPrivateKey
import org.multipaz.crypto.X500Name
import org.multipaz.crypto.X509Cert
import org.multipaz.crypto.X509CertChain
import org.multipaz.document.DocumentStore
import org.multipaz.document.buildDocumentStore
import org.multipaz.documenttype.DocumentType
import org.multipaz.documenttype.DocumentTypeRepository
import org.multipaz.documenttype.knowntypes.DrivingLicense
import org.multipaz.documenttype.knowntypes.PhotoID
import org.multipaz.mdoc.credential.MdocCredential
import org.multipaz.mdoc.issuersigned.buildIssuerNamespaces
import org.multipaz.mdoc.mso.MobileSecurityObject
import org.multipaz.mdoc.util.MdocUtil
import org.multipaz.presentment.SimplePresentmentSource
import org.multipaz.presentment.digitalCredentialsPresentment
import org.multipaz.prompt.promptModelSilentConsent
import org.multipaz.securearea.SecureAreaRepository
import org.multipaz.securearea.software.SoftwareCreateKeySettings
import org.multipaz.securearea.software.SoftwareSecureArea
import org.multipaz.storage.ephemeral.EphemeralStorage
import org.multipaz.util.Logger
import org.multipaz.util.truncateToWholeSeconds

private const val IACA_CERT = "multipaz-harness-iaca.pem"
private const val IACA_KEY = "multipaz-harness-iaca-key.pem"
private const val DOMAIN = "mdoc"
private val PROTOCOLS = setOf("org-iso-mdoc", "openid4vp-v1-signed", "openid4vp-v1-unsigned")

/** Creates the test IACA in [state] unless it is already there, and returns the certificate file. */
private suspend fun init(state: File): File {
    val certFile = File(state, IACA_CERT)
    val keyFile = File(state, IACA_KEY)
    if (certFile.exists() && keyFile.exists()) return certFile
    state.mkdirs()
    // P-384, as the IACA of the Multipaz Test App.
    val key = Crypto.createEcPrivateKey(EcCurve.P384)
    val now = Clock.System.now().truncateToWholeSeconds()
    val cert = MdocUtil.generateIacaCertificate(
        iacaKey = AsymmetricKey.anonymous(key),
        subject = X500Name.fromName("C=US,CN=No Identity SDK Multipaz Harness TEST IACA"),
        serial = ASN1Integer.fromRandom(numBits = 128),
        validFrom = now - 1.days,
        validUntil = now + (5 * 365).days,
        issuerAltNameUrl = "https://github.com/linhoangce/no-identity-sdk",
        crlUrl = "https://github.com/linhoangce/no-identity-sdk/crl",
    )
    certFile.writeText(cert.toPem())
    keyFile.writeText(key.toPem())
    return certFile
}

private fun loadIaca(state: File): AsymmetricKey.X509CertifiedExplicit {
    val certFile = File(state, IACA_CERT)
    val keyFile = File(state, IACA_KEY)
    require(certFile.exists() && keyFile.exists()) { "No test IACA in $state. Run the init command first." }
    val cert = X509Cert.fromPem(certFile.readText())
    return AsymmetricKey.X509CertifiedExplicit(X509CertChain(listOf(cert)), EcPrivateKey.fromPem(keyFile.readText(), cert.ecPublicKey))
}

/** One document of [documentType] with Multipaz's sample data and one device-signed mdoc credential. */
private suspend fun provision(store: DocumentStore, secureArea: SoftwareSecureArea, documentType: DocumentType, dsKey: AsymmetricKey.X509Certified) {
    val mdoc = documentType.mdocDocumentType!!
    val document = store.createDocument(displayName = documentType.displayName)
    val issuerNamespaces = buildIssuerNamespaces {
        for ((namespace, elements) in mdoc.namespaces) {
            addNamespace(namespace) {
                for ((name, element) in elements.dataElements) {
                    element.attribute.sampleValueMdoc?.let { addDataElement(name, it) }
                }
            }
        }
    }
    val credential = MdocCredential.create(
        document = document,
        asReplacementForIdentifier = null,
        domain = DOMAIN,
        secureArea = secureArea,
        docType = mdoc.docType,
        createKeySettings = SoftwareCreateKeySettings.Builder().build(),
    )
    // The validity the Multipaz Test App gives its test documents.
    val now = Clock.System.now().truncateToWholeSeconds()
    val mso = MobileSecurityObject(
        version = "1.0",
        docType = mdoc.docType,
        signedAt = now - 1.hours,
        validFrom = now - 1.hours,
        validUntil = now + 365.days,
        expectedUpdate = null,
        digestAlgorithm = Algorithm.SHA256,
        valueDigests = issuerNamespaces.getValueDigests(Algorithm.SHA256),
        deviceKey = credential.getAttestation().ecPublicKey,
    )
    val issuerAuth = Cose.coseSign1Sign(
        dsKey,
        Cbor.encode(Tagged(Tagged.ENCODED_CBOR, Bstr(Cbor.encode(mso.toDataItem())))),
        true,
        mapOf<CoseLabel, DataItem>(CoseNumberLabel(Cose.COSE_LABEL_ALG) to Algorithm.ES256.coseAlgorithmIdentifier!!.toDataItem()),
        mapOf<CoseLabel, DataItem>(CoseNumberLabel(Cose.COSE_LABEL_X5CHAIN) to dsKey.certChain.toDataItem()),
    )
    credential.certify(ByteString(Cbor.encode(buildCborMap {
        put("nameSpaces", issuerNamespaces.toDataItem())
        put("issuerAuth", RawCbor(Cbor.encode(issuerAuth.toDataItem())))
    })))
}

/** Answers the first request in [input] whose protocol Multipaz handles, as `{protocol, data}`. */
private suspend fun present(state: File, input: String): JsonObject {
    val parsed = Json.decodeFromString<JsonObject>(input)
    val origin = parsed["origin"]!!.jsonPrimitive.content
    val request = parsed["requests"]!!.jsonArray.map { it.jsonObject }.firstOrNull { it["protocol"]?.jsonPrimitive?.content in PROTOCOLS }
        ?: throw IllegalArgumentException("None of the requests uses a protocol this wallet handles: ${PROTOCOLS.joinToString()}.")

    val iaca = loadIaca(state)
    val dsPrivateKey = Crypto.createEcPrivateKey(EcCurve.P256)
    val now = Clock.System.now().truncateToWholeSeconds()
    val dsCert = MdocUtil.generateDsCertificate(
        iacaKey = iaca,
        dsKey = dsPrivateKey.publicKey,
        subject = X500Name.fromName("C=US,CN=No Identity SDK Multipaz Harness TEST DS"),
        serial = ASN1Integer.fromRandom(numBits = 128),
        validFrom = now - 1.hours,
        validUntil = now + 365.days,
    )
    val dsKey = AsymmetricKey.X509CertifiedExplicit(X509CertChain(listOf(dsCert)), dsPrivateKey)

    val documentTypes = listOf(DrivingLicense.getDocumentType(), PhotoID.getDocumentType())
    val repository = DocumentTypeRepository()
    documentTypes.forEach { repository.addDocumentType(it) }
    val storage = EphemeralStorage()
    val secureArea = SoftwareSecureArea.create(storage)
    val store = buildDocumentStore(storage = storage, secureAreaRepository = SecureAreaRepository.Builder().add(secureArea).build()) {}
    documentTypes.forEach { provision(store, secureArea, it, dsKey) }

    // The requester is not in any trust list, as with the Multipaz Test App and an unknown verifier.
    val source = SimplePresentmentSource(
        documentStore = store,
        documentTypeRepository = repository,
        showConsentPromptFn = ::promptModelSilentConsent,
        preferSignatureToKeyAgreement = true,
        domainsMdocSignature = listOf(DOMAIN),
    )
    return digitalCredentialsPresentment(
        protocol = request["protocol"]!!.jsonPrimitive.content,
        data = request["data"]!!.jsonObject,
        appId = null,
        origin = origin,
        preselectedDocuments = emptyList(),
        source = source,
    )
}

fun main(args: Array<String>) {
    // Multipaz logs with println. Standard output carries only the result.
    val out = System.out
    System.setOut(System.err)
    Logger.isDebugEnabled = System.getenv("MULTIPAZ_WALLET_DEBUG") == "1"
    val command = args.getOrNull(0)
    val state = args.getOrNull(1)
    if ((command != "init" && command != "present") || state == null || args.size != 2) {
        System.err.println("Usage: multipaz-wallet init <state-dir>\n       multipaz-wallet present <state-dir>   (reads {\"origin\", \"requests\"} as JSON on standard input)")
        exitProcess(2)
    }
    try {
        val result = runBlocking {
            if (command == "init") init(File(state)).absolutePath
            else Json.encodeToString(JsonObject.serializer(), present(File(state), System.`in`.readBytes().decodeToString()))
        }
        out.println(result)
        out.flush()
    } catch (error: Throwable) {
        var cause: Throwable? = error
        while (cause != null) {
            System.err.println("multipaz-wallet: ${cause::class.simpleName}: ${cause.message}")
            cause = cause.cause
        }
        exitProcess(1)
    }
    exitProcess(0)
}
